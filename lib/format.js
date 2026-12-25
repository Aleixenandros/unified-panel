// SPDX-License-Identifier: Apache-2.0
//
// Date/time helpers shared by the extension and the preferences window.
// Only GLib is imported here so this module also works in prefs.js.

import GLib from 'gi://GLib';

/**
 * Format a date with a GLib strftime-like pattern.
 * A literal "\n" in the pattern becomes a line break.
 *
 * @param {string} pattern
 * @param {GLib.DateTime} [dateTime]
 * @returns {string|null} the formatted text, or null if the pattern is invalid
 */
export function formatDateTime(pattern, dateTime = GLib.DateTime.new_now_local()) {
    return dateTime.format(pattern.replaceAll('\\n', '\n'));
}

/**
 * Whether the pattern shows seconds, so the clock must tick every second.
 *
 * @param {string} pattern
 * @returns {boolean}
 */
export function patternShowsSeconds(pattern) {
    return /%[-_0]?[SsTrc]/.test(pattern);
}

/**
 * Upper-case the first letter ("miércoles" -> "Miércoles").
 *
 * @param {string} text
 * @returns {string}
 */
export function capitalize(text) {
    return text ? text.charAt(0).toLocaleUpperCase() + text.slice(1) : text;
}

/**
 * @param {number} microseconds
 * @returns {string} e.g. "3:07" or "1:02:45"
 */
export function formatDuration(microseconds) {
    const total = Math.floor(microseconds / 1e6);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor(total / 60) % 60;
    const seconds = `${total % 60}`.padStart(2, '0');
    return hours > 0
        ? `${hours}:${`${minutes}`.padStart(2, '0')}:${seconds}`
        : `${minutes}:${seconds}`;
}
