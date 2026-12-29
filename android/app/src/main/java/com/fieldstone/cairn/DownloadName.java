package com.fieldstone.cairn;

import java.net.URLDecoder;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** WebView targets below API 35 do not consistently prefer filename*. */
final class DownloadName {
    private static final Pattern PARAM = Pattern.compile(
        "(?:^|;)\\s*(filename\\*?)\\s*=\\s*(?:\"((?:[^\"\\\\]++|\\\\.)*)\"|([^;]*))", Pattern.CASE_INSENSITIVE);

    private DownloadName() {}

    static String from(String header, String fallback) {
        String basic = null;
        if (header != null && header.length() <= 8192) {
            Matcher params = PARAM.matcher(header);
            while (params.find()) {
                String value = params.group(2) == null ? params.group(3).trim()
                        : params.group(2).replace("\\\"", "\"").replace("\\\\", "\\");
                if (!params.group(1).endsWith("*")) {
                    if (basic == null) basic = clean(value);
                    continue;
                }
                int end = value.indexOf('\'', 6);
                if (!value.regionMatches(true, 0, "UTF-8'", 0, 6) || end < 6) continue;
                try {
                    // RFC 5987 is not application/x-www-form-urlencoded. Keep '+' literal.
                    String name = clean(URLDecoder.decode(value.substring(end+1).replace("+", "%2B"), "UTF-8"));
                    if (name != null && name.indexOf('\uFFFD') < 0) return name;
                } catch (IllegalArgumentException | java.io.UnsupportedEncodingException ignored) {
                    // A broken extended field may have a usable filename fallback.
                }
            }
        }
        if (basic != null) return basic;
        String safe = clean(fallback);
        return safe != null ? safe : "download";
    }

    private static String clean(String value) {
        if (value == null) return null;
        int slash = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'));
        String name = value.substring(slash+1)
                .replaceAll("[\\p{Cntrl}\\p{Cf}<>:\"|?*]", "_").trim()
                .replaceAll("^[. ]+|[. ]+$", "");
        if (name.isEmpty()) return null;
        int dot = name.lastIndexOf('.');
        String ext = dot > 0 && name.length()-dot <= 16 ? name.substring(dot) : "";
        String stem = name.substring(0, name.length()-ext.length());
        if (stem.codePointCount(0, stem.length()) > 240)
            stem = stem.substring(0, stem.offsetByCodePoints(0, 240));
        while (stem.length() > 0 && (stem+ext).getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 240)
            stem = stem.substring(0, stem.offsetByCodePoints(stem.length(), -1));
        return stem+ext;
    }
}
