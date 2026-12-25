// SPDX-License-Identifier: Apache-2.0
//
// Progress bar of the "Now Playing" card: elapsed time, a slider to seek
// and the track length.
//
// GNOME Shell's MprisPlayer does not expose the position, and MPRIS does
// not notify its changes, so it is read while (and only while) the bar is
// on the screen. Uses MprisPlayer's private `_playerProxy` for that.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {formatDuration} from './format.js';

const PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';
const NO_TRACK = '/org/mpris/MediaPlayer2/TrackList/NoTrack';
const POLL_INTERVAL_MS = 500;
const CALL_TIMEOUT_MS = 3000;

export const MediaProgress = GObject.registerClass(
class MediaProgress extends St.BoxLayout {
    constructor() {
        super({
            style_class: 'unified-panel-media-progress',
            x_expand: true,
            visible: false,
        });

        this._player = null;
        this._trackKey = '';
        this._trackId = null;
        this._length = 0; // microseconds, like every MPRIS time
        this._position = 0;
        this._dragKey = null;
        this._updating = false;
        this._pending = null;
        this._pollId = 0;
        // Players that announce a length but cannot tell the position
        this._unsupported = new WeakSet();

        this._elapsedLabel = this._makeTimeLabel();
        this._lengthLabel = this._makeTimeLabel();
        this._slider = new Slider(0);
        this._slider.accessible_name = _('Track position');
        this._slider.y_align = Clutter.ActorAlign.CENTER;

        // Scrolling the panel must not seek when the pointer crosses the bar.
        this._slider.get_actions()
            .filter(action => action instanceof Clutter.ScrollController)
            .forEach(action => this._slider.remove_action(action));

        this.add_child(this._elapsedLabel);
        this.add_child(this._slider);
        this.add_child(this._lengthLabel);

        this._slider.connect('drag-begin', () => (this._dragKey = this._trackKey));
        this._slider.connect('drag-end', () => this._onDragEnd());
        this._slider.connect('notify::value', () => this._onValueChanged());

        this.connect('notify::mapped', () => this._syncPolling());
        this.connect('destroy', () => {
            this._stopPolling();
            this._cancelPending();
            this._player = null;
        });
    }

    _makeTimeLabel() {
        return new St.Label({
            style_class: 'unified-panel-media-time',
            y_align: Clutter.ActorAlign.CENTER,
        });
    }

    /**
     * Show the current track of a player. Call it again when it changes.
     *
     * @param {object|null} player a GNOME Shell `Mpris.MprisPlayer`
     */
    setPlayer(player) {
        const proxy = player?._playerProxy;
        const metadata = proxy?.Metadata ?? {};
        const length = Number(metadata['mpris:length']?.deepUnpack());
        const trackId = metadata['mpris:trackid']?.deepUnpack();
        const trackKey = JSON.stringify([trackId, player?.trackTitle, length]);

        if (player !== this._player || trackKey !== this._trackKey) {
            this._cancelPending();
            this._player = player;
            this._trackKey = trackKey;
            this._trackId = trackId;
            // Live streams have no length, or a huge one.
            this._length = length > 0 && length < Number.MAX_SAFE_INTEGER ? length : 0;
            this._lengthLabel.text = formatDuration(this._length);
            this._setPosition(0);
        }

        const canSeek = proxy?.get_cached_property('CanSeek')?.unpack() ?? false;
        this._slider.reactive = canSeek;
        this._slider.can_focus = canSeek;

        this.visible = this._length > 0 && !this._unsupported.has(player);
        if (this.mapped)
            this._queryPosition();
    }

    _setPosition(position) {
        this._position = Math.clamp(position, 0, this._length);
        this._elapsedLabel.text = formatDuration(this._position);

        this._updating = true;
        this._slider.value = this._length ? this._position / this._length : 0;
        this._updating = false;
    }

    _onValueChanged() {
        if (this._updating)
            return;

        if (this._dragKey !== null)
            this._elapsedLabel.text = formatDuration(this._slider.value * this._length);
        else // moved with the keyboard
            this._seek();
    }

    _onDragEnd() {
        const sameTrack = this._dragKey === this._trackKey;
        this._dragKey = null;
        if (sameTrack)
            this._seek();
    }

    _seek() {
        const target = Math.round(this._slider.value * this._length);
        const offset = target - Math.round(this._position);
        this._setPosition(target);

        // Forget any answer on its way: it has the old position.
        this._cancelPending();

        const id = this._trackId;
        if (typeof id === 'string' && GLib.Variant.is_object_path(id) && id !== NO_TRACK)
            this._call(`${PLAYER_IFACE}.SetPosition`, new GLib.Variant('(ox)', [id, target]));
        else
            this._call(`${PLAYER_IFACE}.Seek`, new GLib.Variant('(x)', [offset]));
    }

    _queryPosition() {
        if (this._pending || this._dragKey !== null)
            return;

        const player = this._player;
        this._call('org.freedesktop.DBus.Properties.Get',
            new GLib.Variant('(ss)', [PLAYER_IFACE, 'Position']),
            reply => {
                const position = Number(reply?.recursiveUnpack()[0]);
                if (Number.isNaN(position)) {
                    this._unsupported.add(player);
                    this.hide();
                } else if (this._dragKey === null) {
                    this._setPosition(position);
                }
            });
    }

    /**
     * Call a D-Bus method of the player. Only one call is awaited at a time.
     *
     * @param {string} method full name, with the interface
     * @param {GLib.Variant} params
     * @param {Function} [onReply] receives the reply, or null if it failed
     */
    _call(method, params, onReply = null) {
        const proxy = this._player?._playerProxy;
        if (!proxy)
            return;

        const cancellable = new Gio.Cancellable();
        this._pending = cancellable;
        proxy.call(method, params, Gio.DBusCallFlags.NO_AUTO_START, CALL_TIMEOUT_MS,
            cancellable, (_proxy, result) => {
                // Cancelled: the bar may even be gone.
                if (this._pending !== cancellable)
                    return;
                this._pending = null;

                let reply = null;
                try {
                    reply = proxy.call_finish(result);
                } catch (e) {
                    console.debug(`Unified Panel: ${method} failed: ${e.message}`);
                }
                onReply?.(reply);
            });
    }

    _cancelPending() {
        const pending = this._pending;
        this._pending = null;
        pending?.cancel();
    }

    _syncPolling() {
        this._stopPolling();
        this._dragKey = null;
        if (!this.mapped)
            return;

        this._queryPosition();
        this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_INTERVAL_MS, () => {
            this._queryPosition();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopPolling() {
        if (this._pollId) {
            GLib.source_remove(this._pollId);
            this._pollId = 0;
        }
    }
});
