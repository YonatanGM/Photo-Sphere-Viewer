import type { Navbar } from '@photo-sphere-viewer/core';
import { AbstractButton, events } from '@photo-sphere-viewer/core';
import { PlayPauseEvent } from '../events';
import pauseIcon from '../icons/pause.svg';
import playIcon from '../icons/play.svg';
import type { VideoPlugin } from '../VideoPlugin';

export class PlayPauseButton extends AbstractButton {
    static override readonly id = 'videoPlay';
    static override readonly groupId = 'video';

    private readonly plugin?: VideoPlugin;

    constructor(navbar: Navbar) {
        super(navbar, {
            className: 'psv-video-play-button',
            hoverScale: true,
            collapsable: false,
            tabbable: true,
            icon: playIcon,
            iconActive: pauseIcon,
        });

        this.plugin = this.viewer.getPlugin('video');

        if (this.plugin) {
            this.viewer.addEventListener(events.PanoramaLoadedEvent.type, this);
            this.viewer.addEventListener(events.TransitionDoneEvent.type, this);
            this.plugin.addEventListener(PlayPauseEvent.type, this);
        }
    }

    override destroy() {
        if (this.plugin) {
            this.viewer.removeEventListener(events.PanoramaLoadedEvent.type, this);
            this.viewer.removeEventListener(events.TransitionDoneEvent.type, this);
            this.plugin.removeEventListener(PlayPauseEvent.type, this);
        }

        super.destroy();
    }

    override isSupported() {
        return !!this.plugin;
    }

    handleEvent(e: Event) {
        switch (e.type) {
            case events.PanoramaLoadedEvent.type:
            case events.TransitionDoneEvent.type:
            case PlayPauseEvent.type:
                this.toggleActive(this.plugin.isPlaying());
                break;
        }
    }

    onClick() {
        this.plugin.playPause();
    }
}
