import type { AdapterConstructor, PanoData, PanoramaPosition, Position, Viewer } from '@photo-sphere-viewer/core';
import { EquirectangularAdapter, PSVError, utils } from '@photo-sphere-viewer/core';
import { Mesh, MeshBasicMaterial, ShaderMaterial, SphereGeometry, Texture } from 'three';
import { AbstractVideoAdapter, AbstractVideoTextureData } from '../../shared/AbstractVideoAdapter';
import { EquirectangularVideoAdapterConfig, EquirectangularVideoPanorama } from './model';

type EquirectangularVideoMesh = Mesh<SphereGeometry, MeshBasicMaterial | ShaderMaterial>;
type EquirectangularVideoTextureData = AbstractVideoTextureData<EquirectangularVideoPanorama, PanoData>;

const getConfig = utils.getConfigParser<EquirectangularVideoAdapterConfig>({
    shader: false,
    resolution: 64,
    autoplay: false,
    muted: false,
});

/**
 * Adapter for equirectangular videos
 */
export class EquirectangularVideoAdapter extends AbstractVideoAdapter<
    EquirectangularVideoPanorama,
    PanoData,
    EquirectangularVideoMesh
> {
    static override readonly id = 'equirectangular-video';
    static override readonly VERSION = PKG_VERSION;

    protected override readonly config: EquirectangularVideoAdapterConfig;

    private adapter: EquirectangularAdapter;

    static withConfig(config: EquirectangularVideoAdapterConfig): [AdapterConstructor, any] {
        return [EquirectangularVideoAdapter, config];
    }

    constructor(viewer: Viewer, config: EquirectangularVideoAdapterConfig) {
        super(viewer);

        this.config = getConfig(config);

        this.adapter = new EquirectangularAdapter(this.viewer, {
            shader: this.config.shader,
            resolution: this.config.resolution,
        });
    }

    override destroy(): void {
        this.adapter.destroy();

        delete this.adapter;

        super.destroy();
    }

    override textureCoordsToSphericalCoords(point: PanoramaPosition, data: PanoData): Position {
        return this.adapter.textureCoordsToSphericalCoords(point, data);
    }

    override sphericalCoordsToTextureCoords(position: Position, data: PanoData): PanoramaPosition {
        return this.adapter.sphericalCoordsToTextureCoords(position, data);
    }

    override async loadTexture(
        panorama: EquirectangularVideoPanorama,
        loader?: boolean,
        newPanoData?: any,
    ): Promise<EquirectangularVideoTextureData> {
        if (panorama.data) {
            newPanoData = panorama.data;
        }
        if (typeof newPanoData === 'function' && panorama.poster) {
            throw new PSVError('Video data cannot be a function when using a poster.');
        }

        // with a poster, the size is the poster's
        const { texture, poster, width, height } = await this.loadVideoTexture(panorama, loader);

        if (typeof newPanoData === 'function') {
            newPanoData = newPanoData(texture.image);
        }

        const panoData = utils.mergePanoData(width, height, newPanoData);

        return { panorama, texture, poster, panoData };
    }

    createMesh({ panoData }: EquirectangularVideoTextureData): EquirectangularVideoMesh {
        return this.adapter.createMesh({ panoData });
    }

    protected applyTexture(mesh: EquirectangularVideoMesh, texture: Texture) {
        if (this.config.shader) {
            (mesh.material as ShaderMaterial).uniforms.map.value = texture;
        } else {
            (mesh.material as MeshBasicMaterial).map = texture;
        }
    }

    setTextureOpacity(mesh: EquirectangularVideoMesh, opacity: number) {
        this.adapter.setTextureOpacity(mesh, opacity);
    }
}
