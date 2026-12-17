// ==========================================
// Shared DOM References & Application State
// ==========================================

const urlParams = new URLSearchParams(window.location.search);

export const dom = {
    // Status & IDs
    status: document.getElementById("status"),
    myId: document.getElementById("my-id"),
    remoteId: document.getElementById("remote-id"),
    connectBtn: document.getElementById("connect"),
    newRoomBtn: document.getElementById("new-room"),
    copyIdBtn: document.getElementById("copy-id"),
    copyInviteBtn: document.getElementById("copy-invite"),

    // Username & Participants
    usernameInput: document.getElementById("username"),
    saveUsernameBtn: document.getElementById("save-username"),
    userListEl: document.getElementById("user-list"),
    userCountEl: document.getElementById("user-count"),

    // Chat
    messages: document.getElementById("messages"),
    messageInput: document.getElementById("message"),
    sendBtn: document.getElementById("send"),
    queueStatusEl: document.getElementById("queue-status"),

    // Pings
    playerPingEl: document.getElementById("player-ping"),
    serverPingEl: document.getElementById("server-ping"),

    // Webcam & Fullscreen
    toggleCameraBtn: document.getElementById("toggle-camera"),
    toggleMicBtn: document.getElementById("toggle-mic"),
    toggleVideoBtn: document.getElementById("toggle-video"),
    mediaStatusEl: document.getElementById("media-status"),
    videoGridEl: document.getElementById("video-grid"),
    exitFullscreenBtn: document.getElementById("exit-fullscreen"),
    localVideoCardEl: document.getElementById("local-video-card"),
    localVideoEl: document.getElementById("local-video"),

    // QR Modal
    qrModal: document.getElementById("qr-modal"),
    showQrBtn: document.getElementById("show-qr"),
    closeQrBtn: document.getElementById("close-qr"),
    qrcodeElement: document.getElementById("qrcode"),
    qrUrlText: document.getElementById("qr-url-text")
};

export const state = {
    // QR Code instance
    qrCodeInstance: null,

    // Read query params for auto-connect: ?join=<PEER_ID>
    autoJoinId: urlParams.get("join"),

    // PeerJS state
    peer: null,
    defaultUsername: "User",
    isHost: false,
    attemptingHostClaim: false,
    hostPeerId: null,

    // Host-relay state: Map<peerId, PeerEntry>
    peers: new Map(),
    roomUsers: [],

    // WebRTC Media (Webcam & Mic) state
    localStream: null,
    outgoingMediaCalls: new Map(), // remotePeerId -> MediaConnection
    incomingMediaCalls: new Map(), // remotePeerId -> { call, cardEl, videoEl, labelEl, fallbackName, autoplayMuted }
    fullscreenPeerId: null,

    // Reconnection state
    signalingRetryTimer: null,
    signalingRetryAttempts: 0,
    destroyed: false,

    // Heartbeat & Ping state
    heartbeatTimer: null,
    serverPingTimer: null,

    // Message buffering & deduplication state
    messageCounter: 0,
    globalPendingQueue: [],
    seenMessageIds: new Set(),
    sentMessages: new Map() // msgId -> { totalRecipients: Set, ackedRecipients: Set, statusEl }
};
