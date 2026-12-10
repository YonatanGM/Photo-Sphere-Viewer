import type { AutorotatePlugin } from '@photo-sphere-viewer/autorotate-plugin';
import type { Viewer } from '@photo-sphere-viewer/core';
import type { VideoPlugin } from '@photo-sphere-viewer/video-plugin';
import { callPlugin, callViewer, checkEventHandler, listenViewerEvent, triggerWindowKeydown, waitViewerReady } from '../../utils';
import { BASE_URL, NO_LOG } from '../../utils/constants';

const TIMEOUT = { timeout: 30000 };
const FADE = { effect: 'fade', speed: 500, rotation: false } as const;

const PHOTO = { equirectangular: BASE_URL + 'sphere-small.jpg' };
const PHOTO_2 = { equirectangular: BASE_URL + 'sphere-test.jpg' };
const VIDEO_URL = BASE_URL + 'equirectangular-video/Ayutthaya_SD.mp4';
const VIDEO = { 'equirectangular-video': { source: VIDEO_URL } };
const VIDEO_2 = { 'equirectangular-video': { source: VIDEO_URL + '?2' } };
const CUBEMAP_VIDEO = { 'cubemap-video': { source: BASE_URL + 'cubemap-video/DreamOfDali_HD.webm' } };
const POSTER_URL = BASE_URL + 'sphere-small.jpg?poster';
const VIDEO_WITH_POSTER = { 'equirectangular-video': { source: VIDEO_URL + '?poster', poster: POSTER_URL } };

describe('plugin: video', () => {
    describe('with photos and videos (MultiAdapter)', () => {
        beforeEach(() => {
            localStorage.photoSphereViewer_touchSupport = 'false';
            cy.visit('e2e/plugins/video.html');
            waitViewerReady();
        });

        it('should hide the video controls on photos', () => {
            callVideo('has video').then(video => expect(video.hasVideo()).to.eq(false));
            checkControls(false);
        });

        it('should fade from a photo to a video', () => {
            const transitionDone = listenViewerEvent('transition-done');

            goTo(VIDEO);

            checkEventHandler(transitionDone, { completed: true });
            callVideo('has video').then(video => expect(video.hasVideo()).to.eq(true));
            checkVideo('playing', video => expect(video.paused).to.eq(false));
            checkControls(true);
        });

        it('should play the new video during the fade', () => {
            // state of the new video 300ms after the start of the fade
            let playingDuringFade: boolean;
            callViewer('listen panorama-loaded').then((viewer) => {
                viewer.addEventListener('panorama-loaded', ({ data }) => {
                    setTimeout(() => {
                        playingDuringFade = !(data.texture.image as HTMLVideoElement).paused;
                    }, 300);
                }, { once: true });
            });

            goTo(VIDEO, { ...FADE, speed: 1500 });

            cy.wrap(null).should(() => expect(playingDuringFade).to.eq(true));
        });

        it('should fade from a video to a photo and release the video', () => {
            let first: HTMLVideoElement;
            goTo(VIDEO);
            callViewer('get video').then((viewer) => {
                first = displayedVideo(viewer);
            });

            goTo(PHOTO);

            cy.then(() => {
                expect(first.paused).to.eq(true);
                expect(first.getAttribute('src')).to.eq(null);
            });
            checkControls(false);
        });

        it('should fade between two videos and release the first one', () => {
            let first: HTMLVideoElement;
            goTo(VIDEO);
            callViewer('get video').then((viewer) => {
                first = displayedVideo(viewer);
            });

            goTo(VIDEO_2);

            cy.then(() => {
                expect(first.paused).to.eq(true);
                expect(first.getAttribute('src')).to.eq(null);
            });
            checkVideo('playing', video => expect(video.paused).to.eq(false));
            checkControls(true);
        });

        it('should fade to and from a cubemap video', () => {
            const transitionDone = listenViewerEvent('transition-done');

            goTo(CUBEMAP_VIDEO);

            checkEventHandler(transitionDone, { completed: true });
            checkVideo('playing', video => expect(video.paused).to.eq(false));

            goTo(PHOTO);

            callVideo('has video').then(video => expect(video.hasVideo()).to.eq(false));
        });

        it('should end an interrupted change cleanly', () => {
            trackVideos();

            callViewer('set panorama (interrupted)').then((viewer) => {
                viewer.setPanorama(VIDEO, { transition: FADE }).catch(() => null);
            });
            callViewer('set panorama').then(TIMEOUT, viewer => viewer.setPanorama(PHOTO_2, { transition: FADE }));

            callVideo('has video').then(video => expect(video.hasVideo()).to.eq(false));
            cy.window().its('videos').then((videos: HTMLVideoElement[]) => {
                expect(videos.filter(v => !v.paused)).to.have.length(0);
            });
        });

        it('should toggle the video with space only on videos', () => {
            callViewer('enable keyboard').then(viewer => viewer.setOption('keyboard', 'always'));

            triggerWindowKeydown(' ');
            callVideo('has video').then(video => expect(video.hasVideo()).to.eq(false));

            goTo(VIDEO);

            triggerWindowKeydown(' ');
            checkVideo('paused', video => expect(video.paused).to.eq(true));

            triggerWindowKeydown(' ');
            checkVideo('playing', video => expect(video.paused).to.eq(false));
        });

        it('should keep pause and volume between videos of the same type', () => {
            goTo(VIDEO);
            callVideo('pause').then((video) => {
                video.pause();
                video.setVolume(0.5);
            });

            goTo(PHOTO);
            goTo(VIDEO_2);

            callViewer('check video').then((viewer) => {
                const video = displayedVideo(viewer);
                expect(video.paused).to.eq(true);
                expect(video.muted).to.eq(false);
                expect(video.volume).to.eq(0.5);
            });
        });

        it('should replace the autorotate settings only while a video is displayed', () => {
            cy.visit('e2e/plugins/video.html?autorotate=true');
            waitViewerReady();

            checkAutorotateConfig({ autostartDelay: 2000, autostartOnIdle: true });

            goTo(VIDEO);
            checkAutorotateConfig({ autostartDelay: 0, autostartOnIdle: false });

            goTo(PHOTO);
            checkAutorotateConfig({ autostartDelay: 2000, autostartOnIdle: true });
        });

        it('should warn when the browser refuses to play the video', () => {
            cy.window().then((win) => {
                cy.stub(win.HTMLMediaElement.prototype, 'play').rejects(new DOMException('refused', 'NotAllowedError'));
                cy.stub(win.console, 'warn').as('warn');
            });

            goTo(VIDEO);

            cy.get('@warn').should('have.been.calledWithMatch', 'Cannot play the video');
            checkVideo('paused', video => expect(video.paused).to.eq(true));
            cy.get('.psv-video-bigbutton').should('have.class', 'psv-video-bigbutton--pause');
        });

        describe('poster', () => {
            it('should display the poster until the video has a frame', () => {
                // the video arrives late
                cy.intercept(VIDEO_URL + '?poster', (req) => {
                    req.on('response', res => res.setDelay(3000));
                });
                cy.intercept(POSTER_URL).as('poster');

                goTo(VIDEO_WITH_POSTER);

                cy.wait('@poster');
                callViewer('check poster').then((viewer) => {
                    expect(getDisplayedTexture(viewer).isVideoTexture).to.not.eq(true);
                });

                waitViewer('check video').should((viewer) => {
                    expect(getDisplayedTexture(viewer).isVideoTexture).to.eq(true);
                });
                checkVideo('playing', video => expect(video.paused).to.eq(false));
            });

            it('should display the poster without transition', () => {
                goTo(VIDEO_WITH_POSTER, false);

                waitViewer('check video').should((viewer) => {
                    expect(getDisplayedTexture(viewer).isVideoTexture).to.eq(true);
                });
            });

            it('should free the poster', () => {
                goTo(VIDEO_WITH_POSTER);

                waitViewer('check video').should((viewer) => {
                    expect(getDisplayedTexture(viewer).isVideoTexture).to.eq(true);
                    expect((viewer.renderer as any).renderer.info.memory.textures).to.eq(1);
                });
            });

            it('should not accept data as a function with a poster', () => {
                callViewer('set panorama').then(TIMEOUT, (viewer) => {
                    return viewer
                        .setPanorama({ 'equirectangular-video': { ...VIDEO_WITH_POSTER['equirectangular-video'], data: () => ({}) } })
                        .then(
                            () => expect.fail('should have failed'),
                            err => expect(err.message).to.contain('cannot be a function'),
                        );
                });
            });
        });
    });

    describe('with the equirectangular video adapter alone', () => {
        beforeEach(() => {
            localStorage.photoSphereViewer_touchSupport = 'false';
            cy.visit('e2e/plugins/video.html?single=true');
            waitViewerReady();
        });

        it('should fade between two videos', () => {
            const transitionDone = listenViewerEvent('transition-done');
            let first: HTMLVideoElement;
            callViewer('get video').then((viewer) => {
                first = displayedVideo(viewer);
            });

            goTo({ source: VIDEO_URL + '?2' });

            checkEventHandler(transitionDone, { completed: true });
            cy.then(() => expect(first.paused).to.eq(true));
            checkVideo('playing', video => expect(video.paused).to.eq(false));
        });

        it('should keep the current time when changing the source without transition', () => {
            checkVideo('playing for 2s', video => expect(video.currentTime).to.be.gt(2));

            goTo({ source: VIDEO_URL + '?hd' }, false);

            checkVideo('playing for 2s', video => expect(video.currentTime).to.be.gt(2));
        });

        it('should replace the autorotate settings like before', () => {
            cy.visit('e2e/plugins/video.html?single=true&autorotate=true');
            waitViewerReady();

            checkAutorotateConfig({ autostartDelay: 0, autostartOnIdle: false });
        });
    });
});

function goTo(panorama: any, transition: any = FADE) {
    callViewer('set panorama').then(TIMEOUT, viewer => viewer.setPanorama(panorama, { transition }));
}

// viewer query retried until the assertion passes
function waitViewer(log: string): Cypress.Chainable<Viewer> {
    cy.log(`Viewer: ${log}`);
    return cy.window(NO_LOG).its('viewer', { ...NO_LOG, ...TIMEOUT });
}

function callVideo(log: string) {
    return callPlugin<VideoPlugin>('video', log);
}

function displayedVideo(viewer: Viewer): HTMLVideoElement {
    return viewer.state.textureData.texture.image;
}

// retried until the assertion passes
function checkVideo(log: string, assertion: (video: HTMLVideoElement) => void) {
    waitViewer(log).should(viewer => assertion(displayedVideo(viewer)));
}

function getDisplayedTexture(viewer: Viewer): any {
    const material = (viewer.renderer as any).mesh.material;
    return material.map ?? material.uniforms?.map?.value;
}

function checkControls(visible: boolean) {
    const check = visible ? 'be.visible' : 'not.be.visible';
    cy.get('.psv-video-progressbar').should(check);
    cy.get('.psv-video-play-button').should(check);
    cy.get('.psv-video-overlay').should(visible ? 'exist' : 'not.be.visible');
}

function checkAutorotateConfig(expected: { autostartDelay: number; autostartOnIdle: boolean }) {
    callPlugin<AutorotatePlugin>('autorotate', 'check config').then((autorotate) => {
        expect({
            autostartDelay: autorotate.config.autostartDelay,
            autostartOnIdle: autorotate.config.autostartOnIdle,
        }).to.deep.eq(expected);
    });
}

function trackVideos() {
    cy.window().then((win) => {
        (win as any).videos = [];
        const createElement = win.document.createElement.bind(win.document);
        cy.stub(win.document, 'createElement').callsFake((tag: string, options?: any) => {
            const el = createElement(tag, options);
            if (tag.toLowerCase() === 'video') {
                (win as any).videos.push(el);
            }
            return el;
        });
    });
}
