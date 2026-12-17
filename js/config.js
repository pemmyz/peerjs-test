// ==========================================
// Configuration, ICE Servers & Room Helpers
// ==========================================

export const HEARTBEAT_INTERVAL = 3000;
export const MAX_MISSED_PINGS = 5;
export const MESSAGE_ACK_TIMEOUT = 10000;
export const SERVER_PING_INTERVAL = 10000;
export const RECONNECT_BASE_DELAY = 1500;
export const RECONNECT_MAX_DELAY = 15000;
export const CONNECT_TIMEOUT = 10000;
export const HOST_PROMOTION_ATTEMPTS = 3;
export const USERNAME_STORAGE_KEY = "peerjs_chat_username";

// ICE Servers (STUN + TURN)
// IMPORTANT: Passing `config.iceServers` to PeerJS replaces its defaults.
// Keep STUN servers here, and uncomment + fill in your TURN server(s)
// (e.g. from Metered.ca or Cloudflare Realtime TURN) for internet connections.
export const ICE_SERVERS = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" }

    // Example TURN entries (uncomment and replace with your credentials):
    // ,{
    //     urls: "turn:your-turn-host.example.com:80",
    //     username: "YOUR_USERNAME",
    //     credential: "YOUR_CREDENTIAL"
    // },
    // {
    //     urls: "turns:your-turn-host.example.com:443?transport=tcp",
    //     username: "YOUR_USERNAME",
    //     credential: "YOUR_CREDENTIAL"
    // }
];

// Dynamically resolves to current origin + path (e.g., GitHub Pages subpath or local IP)
export function getBaseUrl() {
    return `${window.location.origin}${window.location.pathname}`;
}

// Deterministic Host Peer ID shared by browsers opening the same page/room
export function getRoomHostId() {
    const currentParams = new URLSearchParams(window.location.search);
    const room = currentParams.get("room") || "default";
    const key = `${window.location.host}${window.location.pathname}#${room}`;
    let hash = 2166136261;
    for (let i = 0; i < key.length; i++) {
        hash ^= key.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return `p2p-room-host-${(hash >>> 0).toString(36)}`;
}

export function generateRoomKey() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
        return window.crypto.randomUUID().split("-")[0];
    }
    return Math.random().toString(36).slice(2, 10);
}
