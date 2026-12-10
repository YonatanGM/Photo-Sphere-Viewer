import type { TextureData, Viewer } from '@photo-sphere-viewer/core';
import { AbstractAdapter, events, PSVError } from '@photo-sphere-viewer/core';
import { BufferGeometry, Material, Mesh, VideoTexture } from 'three';
import { createVideo } from './video-utils';

export type AbstractVideoPanorama = {
    source: string | MediaStream | HTMLVideoElement;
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
type AbstractVideoTextureData = TextureData<VideoTexture>;

type VideoState = Pick<HTMLVideoElement, 'currentTime' | 'duration' | 'paused' | 'muted' | 'volume'>;

/**
 * Base video adapters class
 * Each texture owns its video: started by setTexture (at the end of the transition, if any), stopped by disposeTexture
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
    // video to start once the transition is done
    private pendingPlay: HTMLVideoElement;
    // videos created here (others belong to the user)
    private readonly ownVideos = new WeakSet<HTMLVideoElement>();
    private readonly frameCallbacks = new Map<HTMLVideoElement, number>();

    constructor(viewer: Viewer) {
        super(viewer);
    }

    override init() {
        super.init();

        this.viewer.addEventListener(events.TransitionDoneEvent.type, this);
    }

    override destroy() {
        this.viewer.removeEventListener(events.TransitionDoneEvent.type, this);

        this.frameCallbacks.forEach((_, video) => this.__stopVideo(video));
        if (this.video) {
            this.__stopVideo(this.video);
        }
        delete this.video;
        delete this.pendingPlay;

        super.destroy();
    }

    /**
     * @internal
     */
    handleEvent(e: Event) {
        if (e instanceof events.TransitionDoneEvent) {
            const video = this.pendingPlay;
            delete this.pendingPlay;
            // an interrupted transition already disposed its video
            if (e.completed && video && video === this.video) {
                video.play();
            }
        }
    }

    override supportsTransition() {
        return true;
    }

    async loadTexture(panorama: AbstractVideoPanorama): Promise<AbstractVideoTextureData> {
        if (typeof panorama !== 'object' || !panorama.source) {
            return Promise.reject(new PSVError('Invalid panorama configuration, are you using the right adapter?'));
        }

        if (!this.viewer.getPlugin('video')) {
            return Promise.reject(new PSVError('Video adapters require VideoPlugin to be loaded too.'));
        }

        let video: HTMLVideoElement;
        if (panorama.source instanceof HTMLVideoElement) {
            video = panorama.source;
        } else {
            video = createVideo({
                src: panorama.source,
                withCredentials: this.viewer.config.withCredentials(panorama.source as any),
                muted: true,
                autoplay: false,
            });
            video.preload = 'auto';
            this.ownVideos.add(video);
        }

        await this.__firstFrame(video);

        const texture = new VideoTexture(video);
        // upload the first frame (no frame callback while paused)
        texture.needsUpdate = true;
        return { panorama, texture };
    }

    /**
     * Starts the video of a texture applied to a mesh
     * During a transition the video waits on its first frame, so only one video plays at a time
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
            if (!transition && previous.duration === video.duration) {
                video.currentTime = previous.currentTime;
            }
        }

        this.video = video;
        this.lastState = null;

        video.muted = muted;
        video.volume = volume;

        if (!paused) {
            if (transition) {
                this.pendingPlay = video;
            } else {
                video.play();
            }
        }

        this.__watchFrames(video);
    }

    disposeTexture({ texture }: AbstractVideoTextureData) {
        const video = texture.image as HTMLVideoElement;

        if (video === this.video) {
            const { currentTime, duration, muted, volume } = video;
            const paused = video.paused && video !== this.pendingPlay;
            this.lastState = { currentTime, duration, paused, muted, volume };
            delete this.video;
        }
        if (video === this.pendingPlay) {
            delete this.pendingPlay;
        }

        this.__stopVideo(video);
        texture.dispose();
    }

    disposeMesh(mesh: AbstractVideoMesh) {
        mesh.geometry.dispose();
        mesh.material.dispose();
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
     * Resolves once the first frame is decoded
     * Some browsers (iOS Safari) load no frame before playback: try a muted play
     */
    private __firstFrame(video: HTMLVideoElement): Promise<void> {
        return new Promise((resolve, reject) => {
            let timeout: ReturnType<typeof setTimeout>;

            const done = (err?: any) => {
                clearTimeout(timeout);
                video.removeEventListener('loadeddata', onData);
                video.removeEventListener('loadedmetadata', onMetadata);
                video.removeEventListener('error', onError);
                err ? reject(err) : resolve();
            };

            const onData = () => done();
            const onError = () => done(video.error ?? new PSVError('Unable to load video'));
            const onMetadata = () => {
                timeout = setTimeout(() => {
                    const muted = video.muted;
                    video.muted = true;
                    video.play().then(
                        () => {
                            video.pause();
                            video.muted = muted;
                        },
                        () => {
                            video.muted = muted;
                            done();
                        },
                    );
                }, 1000);
            };

            if (video.readyState >= video.HAVE_CURRENT_DATA) {
                resolve();
                return;
            }

            video.addEventListener('loadeddata', onData);
            video.addEventListener('loadedmetadata', onMetadata);
            video.addEventListener('error', onError);

            if (video.readyState >= video.HAVE_METADATA) {
                onMetadata();
            }
        });
    }
}
