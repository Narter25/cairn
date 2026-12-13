package com.fieldstone.cairn;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;

/**
 * What the system says about the network the phone is on right now: its kind, whether Android found internet behind it, whether it
 * is a captive portal (a Wi-Fi that wants a sign-in), whether a VPN is active and how DNS is set up. Read-only and local.
 */
final class NetInfo {
    boolean connected;
    boolean validated;
    boolean captive;
    boolean vpn;
    /** One readable line for the report, for example "Wi-Fi; validated: yes; captive portal: no; VPN: no; Private DNS: off". */
    String text = "unknown";

    static NetInfo read(Context context) {
        NetInfo info = new NetInfo();
        try {
            ConnectivityManager cm = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
            Network network = cm == null ? null : cm.getActiveNetwork();
            if (network == null) {
                info.text = "no active network";
                return info;
            }
            NetworkCapabilities caps = cm.getNetworkCapabilities(network);
            if (caps == null) return info;
            info.connected = true;
            info.validated = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
            info.captive = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_CAPTIVE_PORTAL);
            info.vpn = caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN);

            StringBuilder kinds = new StringBuilder();
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) kinds.append("Wi-Fi");
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) kinds.append(kinds.length() > 0 ? "+" : "").append("mobile");
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) kinds.append(kinds.length() > 0 ? "+" : "").append("Ethernet");
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_BLUETOOTH)) kinds.append(kinds.length() > 0 ? "+" : "").append("Bluetooth");
            if (kinds.length() == 0) kinds.append(info.vpn ? "VPN" : "other");

            String dns = "n/a (Android 8.1 and older)";
            if (Build.VERSION.SDK_INT >= 28) {
                LinkProperties link = cm.getLinkProperties(network);
                if (link == null) dns = "unknown";
                else if (link.getPrivateDnsServerName() != null) dns = "hostname set";
                else if (link.isPrivateDnsActive()) dns = "automatic, in use";
                else dns = "off";
            }
            info.text = kinds + "; validated: " + yes(info.validated) + "; captive portal: " + yes(info.captive)
                    + "; VPN: " + yes(info.vpn) + "; Private DNS: " + dns;
        } catch (RuntimeException e) {
            // no permission or no connectivity service: the line stays "unknown"
        }
        return info;
    }

    private static String yes(boolean b) {
        return b ? "yes" : "no";
    }
}
