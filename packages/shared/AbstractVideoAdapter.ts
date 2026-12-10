import type { Size, TextureData, Viewer } from '@photo-sphere-viewer/core';
import { AbstractAdapter, PSVError, utils } from '@photo-sphere-viewer/core';
import { BufferGeometry, Material, Mesh, Texture, VideoTexture } from 'three';
import { createVideo } from './video-utils';

export type AbstractVideoPanorama = {
    source: string | MediaStream | HTMLVideoElement;
    /**
     * image of the first frame, displayed until the video has loaded its first frame
     */
    poster?: string;
};

export type AbstractVideoAdapterConfig = {
    /**
     * automatically start the video
     * @default false
     */
    autoplay?: boolean;
    /**
     * initially mute the video
     * @default false
     */
    muted?: boolean;
};

type AbstractVideoMesh = Mesh<BufferGeometry, Material>;

export type AbstractVideoTextureData<TPanorama = AbstractVideoPanorama, TData = any> = TextureData<
    VideoTexture,
    TPanorama,
    TData
> & {
    poster?: Texture;
};

type VideoState = Pick<HTMLVideoElement, 'currentTime' | 'duration' | 'paused' | 'muted' | 'volume'>;

/**
 * Base video adapters class
 * Each texture owns its video: started by setTexture, stopped by disposeTexture
 * The poster, if any, is displayed until the video has a frame
 */
export abstract class AbstractVideoAdapter<
    TPanorama extends AbstractVideoPanorama,
    TData,
    TMesh extends AbstractVideoMesh,
> extends AbstractAdapter<TPanorama, TData, VideoTexture, TMesh> {
    protected abstract readonly config: AbstractVideoAdapterConfig;

    // video of the last applied texture
    private video: HTMLVideoElement;
    // state of the last video when disposed
    private lastState: VideoState;
    // videos created here (others belong to the user)
    private readonly ownVideos = new WeakSet<HTMLVideoElement>();
    private readonly frameCallbacks = new Map<HTMLVideoElement, number>();
    // displayed videos waiting for their first frame
    private readonly frameWaits = new Map<HTMLVideoElement, () => void>();

    constructor(viewer: Viewer) {
        super(viewer);
    }

    override destroy() {
        this.frameWaits.forEach(cancel => cancel());
        this.frameWaits.clear();
        this.frameCallbacks.forEach((_, video) => this.__stopVideo(video));
        if (this.video) {
            this.__stopVideo(this.video);
        }
        delete this.video;

        super.destroy();
    }

    override supportsTransition() {
        return true;
    }

    /**
     * Applies the texture of the video, or of the poster, to the mesh
     */
    protected abstract applyTexture(mesh: TMesh, texture: Texture): void;

    loadTexture(panorama: TPanorama, loader?: boolean): Promise<AbstractVideoTextureData<TPanorama, TData>> {
        return this.loadVideoTexture(panorama, loader);
    }

    /**
     * Loads the video, or the poster if any (the video loads in the background), and returns the size of the panorama
     */
    protected async loadVideoTexture(
        panorama: TPanorama,
        loader = true,
    ): Promise<AbstractVideoTextureData<TPanorama, TData> & Size> {
        if (typeof panorama !== 'object' || !panorama.source) {
            return Promise.reject(new PSVError('Invalid panorama configuration, are you using the right adapter?'));
        }

        if (!this.viewer.getPlugin('video')) {
            return Promise.reject(new PSVError('Video adapters require VideoPlugin to be loaded too.'));
        }

        if (panorama.poster) {
            const img = await this.viewer.textureLoader.loadImage(
                panorama.poster,
                loader ? p => this.viewer.textureLoader.dispatchProgress(p) : null,
                panorama.poster,
            );

            const video = this.__createVideo(panorama);

            return {
                panorama,
                texture: new VideoTexture(video),
                poster: utils.createSizedTexture(img),
                width: img.width,
                height: img.height,
            };
        }

        const video = this.__createVideo(panorama);

        await this.__firstFrame(video);

        const texture = new VideoTexture(video);
        // upload the first frame (no frame callback while paused)
        texture.needsUpdate = true;
        return { panorama, texture, width: video.videoWidth, height: video.videoHeight };
    }

    setTexture(mesh: TMesh, { texture, poster }: AbstractVideoTextureData<TPanorama, TData>, transition: boolean) {
        const video = texture.image as HTMLVideoElement;
        const hasFrame = video.readyState >= video.HAVE_CURRENT_DATA;

        // the poster is displayed until the video has a frame
        this.applyTexture(mesh, poster && !hasFrame ? poster : texture);
        if (!hasFrame) {
            this.__waitFirstFrame(mesh, texture, poster);
        }

        this.switchVideo(texture, transition);
    }

    /**
     * Starts the video of a texture applied to a mesh
     */
    protected switchVideo(texture: VideoTexture, transition = false) {
        const video = texture.image as HTMLVideoElement;

        let paused = !this.config.autoplay;
        let muted = this.config.muted;
        let volume = 1;
        const previous: VideoState = this.video ?? this.lastState;
        if (previous) {
            ({ paused, muted, volume } = previous);

            // keep current time when switching resolution
            if (!transition) {
                const { currentTime, duration } = previous;
                const keepTime = () => {
                    if (video.duration === duration) {
                        video.currentTime = currentTime;
                    }
                };
                if (video.readyState >= video.HAVE_METADATA) {
                    keepTime();
                } else {
                    video.addEventListener('loadedmetadata', keepTime, { once: true });
                }
            }
        }

        this.video = video;
        this.lastState = null;

        video.muted = muted;
        video.volume = volume;

        if (!paused) {
            this.__play(video);
        }

        this.__watchFrames(video);
    }

    disposeTexture({ texture, poster }: AbstractVideoTextureData) {
        const video = texture.image as HTMLVideoElement;

        this.frameWaits.get(video)?.();

        if (video === this.video) {
            const { currentTime, duration, paused, muted, volume } = video;
            this.lastState = { currentTime, duration, paused, muted, volume };
            delete this.video;
        }

        this.__stopVideo(video);
        texture.dispose();
        poster?.dispose();
    }

    disposeMesh(mesh: AbstractVideoMesh) {
        mesh.geometry.dispose();
        mesh.material.dispose();
    }

    private __createVideo(panorama: AbstractVideoPanorama): HTMLVideoElement {
        if (panorama.source instanceof HTMLVideoElement) {
            return panorama.source;
        }

        const video = createVideo({
            src: panorama.source,
            withCredentials: this.viewer.config.withCredentials(panorama.source as any),
            muted: true,
            autoplay: false,
        });
        video.preload = 'auto';
        this.ownVideos.add(video);
        return video;
    }

    /**
     * Displays the first frame of the video once available, in place of the poster if any
     */
    private __waitFirstFrame(mesh: TMesh, texture: VideoTexture, poster?: Texture) {
        const video = texture.image as HTMLVideoElement;

        const cancel = () => {
            video.removeEventListener('loadeddata', onData);
            video.removeEventListener('error', onError);
            this.frameWaits.delete(video);
        };
        const onData = () => {
            cancel();
            texture.needsUpdate = true;
            if (poster) {
                this.applyTexture(mesh, texture);
                poster.dispose();
            }
            this.viewer.needsUpdate();
        };
        const onError = () => {
            cancel();
            utils.logWarn(`Cannot load the video: ${video.error?.message ?? 'unknown error'}`);
        };

        video.addEventListener('loadeddata', onData);
        video.addEventListener('error', onError);
        this.frameWaits.set(video, cancel);
    }

    /**
     * Renders each new frame of the video
     */
    private __watchFrames(video: HTMLVideoElement) {
        if (this.frameCallbacks.has(video)) {
            return;
        }
        if ('requestVideoFrameCallback' in video) {
            const onFrame = () => {
                this.viewer.needsUpdate();
                this.frameCallbacks.set(video, video.requestVideoFrameCallback(onFrame));
            };
            this.frameCallbacks.set(video, video.requestVideoFrameCallback(onFrame));
        } else {
            this.frameCallbacks.set(video, -1);
            this.viewer.needsContinuousUpdate(true);
        }
    }

    /**
     * Stops the video and frees its resources
     */
    private __stopVideo(video: HTMLVideoElement) {
        if (this.frameCallbacks.has(video)) {
            const handle = this.frameCallbacks.get(video);
            if (handle === -1) {
                this.viewer.needsContinuousUpdate(false);
            } else {
                video.cancelVideoFrameCallback(handle);
            }
            this.frameCallbacks.delete(video);
        }

        video.pause();

        if (this.ownVideos.has(video)) {
            video.removeAttribute('src');
            video.srcObject = null;
            video.load();
            this.ownVideos.delete(video);
        }
    }

    /**
     * Starts a video, the browser may refuse to without user interaction (the video stays paused)
     */
    private __play(video: HTMLVideoElement) {
        video.play().catch((err: DOMException) => {
            // AbortError: interrupted by pause() or by a new source
            if (err.name !== 'AbortError') {
                utils.logWarn(`Cannot play the video: ${err.message}`);
            }
        });
    }

    /**
     * Resolves once the first frame is decoded
     * Some browsers (iOS Safari) stop loading before the first frame until the video is played:
     * when the loading is suspended without a frame, a muted playback is started to get one
     */
    private __firstFrame(video: HTMLVideoElement): Promise<void> {
        return new Promise((resolve, reject) => {
            const muted = video.muted;
            let started = false;
            let refused = false;

            const cleanup = () => {
                video.removeEventListener('loadeddata', onData);
                video.removeEventListener('suspend', onSuspend);
                video.removeEventListener('error', onError);
            };

            const onData = () => {
                cleanup();
                if (!started) {
                    resolve();
                    return;
                }
                // back to the first frame
                video.pause();
                video.muted = muted;
                if (video.currentTime === 0) {
                    resolve();
                } else {
                    video.addEventListener('seeked', () => resolve(), { once: true });
                    video.currentTime = 0;
                }
            };

            // no frame will come: continue without it if the size of the video is known
            const giveUp = () => {
                cleanup();
                if (video.readyState >= video.HAVE_METADATA) {
                    resolve();
                } else {
                    reject(new PSVError('The browser does not load the video before it is played, use a poster.'));
                }
            };

            const onSuspend = () => {
                if (started || video.readyState >= video.HAVE_CURRENT_DATA) {
                    return;
                }
                if (refused) {
                    giveUp();
                    return;
                }
                started = true;
                video.muted = true;
                video.play().catch(() => {
                    started = false;
                    refused = true;
                    video.muted = muted;
                    // the browser may still be loading the first frame
                    if (video.networkState === video.NETWORK_IDLE) {
                        giveUp();
                    }
                });
            };

            const onError = () => {
                cleanup();
                reject(video.error ?? new PSVError('Unable to load video'));
            };

            if (video.readyState >= video.HAVE_CURRENT_DATA) {
                resolve();
                return;
            }

            video.addEventListener('loadeddata', onData);
            video.addEventListener('suspend', onSuspend);
            video.addEventListener('error', onError);

            if (video.networkState === video.NETWORK_IDLE) {
                onSuspend();
            }
        });
    }
}
