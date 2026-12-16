package com.fieldstone.cairn;

import java.net.URI;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Only the app's primary pages may request a short, fixed set of actions. No arbitrary intents or URLs. */
final class DeviceAction {
    static final String PREFIX = "cairn-device:";
    private static final Pattern ALARM = Pattern.compile("alarm:([01][0-9]|2[0-3]):([0-5][0-9])");
    private static final Pattern TIMER = Pattern.compile("timer:([1-9][0-9]{0,4})");

    enum Kind { ALARM, TIMER, ALARMS, WIFI, BLUETOOTH, SOUND, DISPLAY, BATTERY }
    final Kind kind;
    final int value; // local minutes after midnight for an alarm, seconds for a timer

    private DeviceAction(Kind kind, int value) {
        this.kind = kind;
        this.value = value;
    }

    static boolean trusted(String base, String page, String source) {
        if (base == null || page == null || source == null || !base.startsWith("https://")) return false;
        try {
            URI root = URI.create(base);
            String origin = "https://" + root.getRawAuthority();
            // The prompt callback can report the origin only. Check the visible page independently.
            if (!source.equals(page) && !source.equals(origin) && !source.equals(origin + "/")) return false;
            if (root.getHost() == null || root.getUserInfo() != null || !page.startsWith(base + "/")) return false;
            String route = URI.create(page).getRawPath().substring(root.getRawPath().length());
            return route.matches("/(?:(?:artifacts|c/[A-Za-z0-9_-]+)/?)?");
        } catch (IllegalArgumentException | IndexOutOfBoundsException ignored) {
            return false;
        }
    }

    static DeviceAction parse(String request) {
        if (request == null || !request.startsWith(PREFIX) || request.length() > 40) return null;
        String action = request.substring(PREFIX.length());
        Matcher alarm = ALARM.matcher(action);
        if (alarm.matches()) return new DeviceAction(Kind.ALARM, Integer.parseInt(alarm.group(1)) * 60 + Integer.parseInt(alarm.group(2)));
        Matcher timer = TIMER.matcher(action);
        if (timer.matches()) {
            int seconds = Integer.parseInt(timer.group(1));
            return seconds <= 86400 ? new DeviceAction(Kind.TIMER, seconds) : null;
        }
        switch (action) {
            case "alarms": return new DeviceAction(Kind.ALARMS, 0);
            case "wifi": return new DeviceAction(Kind.WIFI, 0);
            case "bluetooth": return new DeviceAction(Kind.BLUETOOTH, 0);
            case "sound": return new DeviceAction(Kind.SOUND, 0);
            case "display": return new DeviceAction(Kind.DISPLAY, 0);
            case "battery": return new DeviceAction(Kind.BATTERY, 0);
            default: return null;
        }
    }
}
