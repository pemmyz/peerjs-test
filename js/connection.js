// ==========================================
// PeerJS Lifecycle, Host-Relay Connections & Heartbeat
// ==========================================

import {
    HEARTBEAT_INTERVAL,
    MAX_MISSED_PINGS,
    RECONNECT_BASE_DELAY,
    RECONNECT_MAX_DELAY,
    CONNECT_TIMEOUT,
    HOST_PROMOTION_ATTEMPTS,
    USERNAME_STORAGE_KEY,
    ICE_SERVERS,
    getBaseUrl,
    getRoomHostId,
    generateRoomKey
} from "./config.js";
import { dom, state } from "./state.js";
import {
    setStatus,
    sanitizeUsername,
    getUsername,
    addMessage,
    addSystemMessage,
    renderUserList,
    updateAggregatedPing,
    updateRoomStatus,
    updateQueueStatusUI,
    updatePingUI,
    startServerPing,
    stopServerPing
} from "./ui.js";
import {
    setDeliveryFailureHandler,
    safeSend,
    broadcastToOpenPeers,
    broadcastSystemEvent,
    markOutboxUnsent,
    flushGlobalPendingQueue,
    flushPeerOutbox,
    checkMessageDeliveryTimeouts,
    handleMessageAck,
    updateSentMessageStatus,
    relayChatMessage
} from "./messaging.js";
import {
    handleIncomingCall,
    syncOutgoingMediaCalls,
    cleanupPeerMedia,
    closeAllMediaCalls,
    pruneLeftPeerMediaFromRoster,
    removeIncomingMediaCall
} from "./media.js";
import { closeQrModal } from "./invite.js";

// ==========================================
// PEER REGISTRY & TIMER HELPERS
// ==========================================

export function getOrCreatePeer(peerId, username = null) {
    let entry = state.peers.get(peerId);
    if (!entry) {
        entry = {
            id: peerId,
            username: sanitizeUsername(username, peerId),
            conn: null,
            hasConnectedOnce: false,
            announcedJoin: false,
            left: false,
            lastPong: Date.now(),
            unansweredPings: 0,
            awaitingPong: false,
            rtt: null,
            reconnectAttempts: 0,
            reconnectTimer: null,
            connectTimer: null,
            outbox: []
        };
        state.peers.set(peerId, entry);
    } else if (username) {
        entry.username = sanitizeUsername(username, peerId);
    }
    return entry;
}

export function clearReconnectTimer(entry) {
    if (entry.reconnectTimer) {
        clearTimeout(entry.reconnectTimer);
        entry.reconnectTimer = null;
    }
}

export function clearConnectTimer(entry) {
    if (entry.connectTimer) {
        clearTimeout(entry.connectTimer);
        entry.connectTimer = null;
    }
}

export function buildRoomRoster() {
    const list = [
        {
            id: state.peer.id,
            username: getUsername(),
            role: "host",
            connected: true
        }
    ];
    for (const entry of state.peers.values()) {
        if (entry.left) continue;
        list.push({
            id: entry.id,
            username: entry.username,
            role: "client",
            connected: Boolean(entry.conn && entry.conn.open)
        });
    }
    return list;
}

export function broadcastRoomRoster() {
    if (!state.isHost || !state.peer || !state.peer.id) return;
    broadcastToOpenPeers({
        type: "room-users",
        users: buildRoomRoster()
    });
}

// ==========================================
// INITIALIZE PEERJS
// ==========================================

export function initializePeer() {
    const hasTurnServer = ICE_SERVERS.some(server => {
        const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
        return urls.some(u => typeof u === "string" && (u.startsWith("turn:") || u.startsWith("turns:")));
    });

    if (!hasTurnServer) {
        console.warn("No TURN server configured in ICE_SERVERS. Connections across different networks/mobile data may hang at ICE negotiation.");
    }

    const defaultHostId = getRoomHostId();

    if (state.autoJoinId) {
        // Explicit ?join=<HOST_ID> link: join directly as a Client
        startClientPeer(state.autoJoinId);
    } else {
        // First browser to load claims the shared Host ID; others fall back to Client
        startHostPeer(defaultHostId);
    }
}

function startHostPeer(targetHostId) {
    state.attemptingHostClaim = true;
    state.isHost = true;
    state.hostPeerId = targetHostId;
    state.destroyed = false;

    setStatus("Starting room (claiming relay host)...");

    const currentPeer = new Peer(targetHostId, {
        debug: 3,
        config: {
            iceServers: ICE_SERVERS
        }
    });
    state.peer = currentPeer;
    attachPeerListeners(currentPeer);
}

function startClientPeer(targetHostId) {
    state.attemptingHostClaim = false;
    state.isHost = false;
    state.hostPeerId = targetHostId;
    state.destroyed = false;

    setStatus("Connecting as client to relay host...");

    const currentPeer = new Peer({
        debug: 3,
        config: {
            iceServers: ICE_SERVERS
        }
    });
    state.peer = currentPeer;
    attachPeerListeners(currentPeer);
}

function attachPeerListeners(currentPeer) {
    currentPeer.on("open", id => {
        if (state.peer !== currentPeer) return;
        console.log("PeerJS connected:", id);

        state.attemptingHostClaim = false;
        state.signalingRetryAttempts = 0;
        if (dom.myId) dom.myId.textContent = id;
        state.defaultUsername = `User-${id.slice(0, 4)}`;
        if (dom.usernameInput && !dom.usernameInput.value.trim()) {
            dom.usernameInput.placeholder = `Nickname (default: ${state.defaultUsername})`;
        }

        renderUserList();
        updateRoomStatus();
        startServerPing();

        if (!state.isHost && state.hostPeerId && state.hostPeerId !== id && !state.peers.has(state.hostPeerId)) {
            console.log("Auto-connecting to relay host:", state.hostPeerId);
            if (dom.remoteId) dom.remoteId.value = state.hostPeerId;
            connectToPlayer(state.hostPeerId);
            return;
        }

        // If signaling recovered and any peer P2P links are down
        if (!state.isHost) {
            for (const entry of state.peers.values()) {
                if ((!entry.conn || !entry.conn.open) && !entry.left) {
                    scheduleReconnect(entry.id);
                }
            }
        }

        syncOutgoingMediaCalls();
    });

    // Incoming WebRTC media call
    currentPeer.on("call", call => {
        if (state.peer !== currentPeer) return;
        handleIncomingCall(call);
    });

    // Incoming DataConnection
    currentPeer.on("connection", conn => {
        if (state.peer !== currentPeer) return;
        console.log("Incoming connection:", conn.peer);

        if (!state.isHost) {
            console.warn("Ignoring incoming connection because this peer is a client");
            conn.close();
            return;
        }

        const existing = state.peers.get(conn.peer);
        if (existing && existing.conn && existing.conn !== conn) {
            // Replace stale/half-open connection when a client reconnects with the same Peer ID
            const staleConn = existing.conn;
            existing.conn = null;
            existing.rtt = null;
            existing.awaitingPong = false;
            existing.unansweredPings = 0;
            clearConnectTimer(existing);
            markOutboxUnsent(existing);
            try {
                staleConn.close();
            } catch (e) {
                // ignore
            }
        }

        setupConnection(conn);
    });

    currentPeer.on("disconnected", () => {
        if (state.peer !== currentPeer) return;
        console.warn("PeerJS Cloud disconnected");
        setStatus("Lost PeerJS Cloud connection...");
        updatePingUI(dom.serverPingEl, null);
        retrySignaling();
    });

    currentPeer.on("error", error => {
        if (state.peer !== currentPeer) return;

        // Another browser already opened first and holds the Host ID -> join as Client
        if (state.attemptingHostClaim && error.type === "unavailable-id") {
            console.log("Relay host already active; joining as client...");
            state.attemptingHostClaim = false;
            state.peer = null;
            try {
                currentPeer.destroy();
            } catch (e) {
                // ignore
            }
            setTimeout(() => {
                if (!state.destroyed) {
                    startClientPeer(state.hostPeerId);
                }
            }, 150);
            return;
        }

        console.error("PeerJS error:", error);
        setStatus("PeerJS error: " + error.type);

        if (error.type === "peer-unavailable") {
            const match = error.message && error.message.match(/peer\s+([^\s]+)/i);
            const unavailableId = (match && match[1]) || state.hostPeerId;

            if (!state.isHost && unavailableId && state.peers.has(unavailableId)) {
                const entry = state.peers.get(unavailableId);
                clearConnectTimer(entry);
                if (entry.conn && !entry.conn.open) {
                    entry.conn = null;
                    entry.rtt = null;
                }
                if (!entry.left) {
                    if (
                        !state.autoJoinId &&
                        unavailableId === getRoomHostId() &&
                        entry.reconnectAttempts >= HOST_PROMOTION_ATTEMPTS
                    ) {
                        promoteToHost(entry);
                    } else {
                        scheduleReconnect(unavailableId);
                    }
                }
                renderUserList();
            }
        }

        if (error.type === "network") {
            updatePingUI(dom.serverPingEl, null);
            retrySignaling();
        }
    });

    currentPeer.on("close", () => {
        if (state.peer !== currentPeer) return;
        console.log("PeerJS instance closed");
        stopServerPing();
        updatePingUI(dom.serverPingEl, null);
    });
}

// ==========================================
// PEERJS CLOUD RECONNECTION
// ==========================================

export function retrySignaling() {
    if (state.signalingRetryTimer || state.destroyed) return;

    state.signalingRetryTimer = setTimeout(() => {
        state.signalingRetryTimer = null;

        if (state.destroyed) return;

        if (!state.peer || state.peer.destroyed || state.signalingRetryAttempts >= 3) {
            console.log("Recreating PeerJS signaling session...");
            state.signalingRetryAttempts = 0;
            const oldPeer = state.peer;
            state.peer = null;
            if (oldPeer && !oldPeer.destroyed) {
                try {
                    oldPeer.destroy();
                } catch (e) {
                    // ignore
                }
            }
            if (state.isHost) {
                startHostPeer(state.hostPeerId || getRoomHostId());
            } else {
                startClientPeer(state.hostPeerId || getRoomHostId());
            }
            return;
        }

        if (state.peer.disconnected) {
            state.signalingRetryAttempts++;
            console.log("Reconnecting to PeerJS Cloud...");
            try {
                state.peer.reconnect();
            } catch (error) {
                console.error("Signaling reconnect failed:", error);
            }
            if (state.peer.disconnected) retrySignaling();
        }
    }, 3000);
}

// ==========================================
// CONNECT TO HOST / ROOM MANAGEMENT
// ==========================================

export function connectToPlayer(id, isAuto = false) {
    id = id.trim();

    if (!id) return;

    if (!state.peer || !state.peer.id) {
        setStatus("PeerJS is not ready yet");
        return;
    }

    if (id === state.peer.id) {
        setStatus("You are already hosting this room!");
        return;
    }

    // Switching to act as a client connected to the specified host ID
    if (state.isHost) {
        if (state.peers.size > 0) {
            setStatus("Already hosting active room clients; open another browser to join as client.");
            return;
        }
        for (const entry of state.peers.values()) {
            if (entry.conn) {
                try {
                    entry.conn.close();
                } catch (e) {
                    // ignore
                }
            }
        }
        state.peers.clear();
        state.isHost = false;
    }
    state.hostPeerId = id;

    const entry = getOrCreatePeer(id);
    entry.left = false;

    if (entry.conn && entry.conn.open) {
        if (!isAuto) setStatus("Already connected to this user!");
        return;
    }

    if (entry.conn && !entry.conn.open) {
        if (!isAuto) setStatus("Connection already in progress...");
        return;
    }

    if (!isAuto) {
        entry.reconnectAttempts = 0;
        setStatus("Connecting to relay host...");
    }

    const conn = state.peer.connect(id, {
        reliable: true
    });

    setupConnection(conn);
}

export function createNewRoom() {
    // Notify current room before switching
    broadcastToOpenPeers({
        type: "leave",
        peerId: state.peer ? state.peer.id : null
    });

    stopHeartbeat();
    closeAllMediaCalls();

    for (const entry of state.peers.values()) {
        clearReconnectTimer(entry);
        clearConnectTimer(entry);
        if (entry.conn) {
            try {
                entry.conn.close();
            } catch (e) {
                // ignore
            }
        }
    }

    state.peers.clear();
    state.roomUsers = [];
    state.globalPendingQueue.length = 0;
    state.seenMessageIds.clear();
    state.sentMessages.clear();
    if (dom.messages) dom.messages.innerHTML = "";
    if (dom.remoteId) dom.remoteId.value = "";
    state.autoJoinId = null;
    state.attemptingHostClaim = false;
    state.signalingRetryAttempts = 0;

    const oldPeer = state.peer;
    state.peer = null;
    if (oldPeer && !oldPeer.destroyed) {
        try {
            oldPeer.destroy();
        } catch (e) {
            // ignore
        }
    }

    const newRoomKey = generateRoomKey();
    const newUrl = `${getBaseUrl()}?room=${encodeURIComponent(newRoomKey)}`;
    window.history.replaceState({}, "", newUrl);

    if (dom.myId) dom.myId.textContent = "Connecting...";
    updatePingUI(dom.playerPingEl, null);
    updateQueueStatusUI();
    renderUserList();
    addSystemMessage(`Created new room (key: ${newRoomKey})`);

    setTimeout(() => {
        if (!state.destroyed) {
            startHostPeer(getRoomHostId());
        }
    }, 100);
}

function promoteToHost(oldHostEntry) {
    console.log("Default room host unavailable; promoting this client to relay host...");

    if (oldHostEntry) {
        clearReconnectTimer(oldHostEntry);
        clearConnectTimer(oldHostEntry);
        for (const item of oldHostEntry.outbox) {
            if (!state.globalPendingQueue.some(q => q.id === item.id)) {
                state.globalPendingQueue.push({
                    id: item.id,
                    message: item.message,
                    senderId: item.senderId,
                    senderName: item.senderName,
                    timestamp: item.timestamp
                });
            }
        }
    }

    closeAllMediaCalls();
    state.peers.clear();
    state.roomUsers = [];

    const oldPeer = state.peer;
    state.peer = null;
    if (oldPeer && !oldPeer.destroyed) {
        try {
            oldPeer.destroy();
        } catch (e) {
            // ignore
        }
    }

    addSystemMessage("Previous host left. Becoming the new room relay host...");
    setTimeout(() => {
        if (!state.destroyed) {
            startHostPeer(getRoomHostId());
        }
    }, 150);
}

export function forceDisconnectAndReconnect(entry, reason) {
    if (!entry) return;

    console.warn(`Disconnecting peer ${entry.id}: ${reason}`);
    clearConnectTimer(entry);

    const oldConn = entry.conn;
    entry.conn = null;
    entry.rtt = null;
    entry.awaitingPong = false;
    entry.unansweredPings = 0;
    if (!state.isHost) state.roomUsers = [];
    markOutboxUnsent(entry);

    if (oldConn) {
        try {
            oldConn.close();
        } catch (e) {
            // ignore
        }
    }

    if (!entry.left) {
        if (entry.announcedJoin) {
            if (state.isHost) {
                broadcastSystemEvent(`${entry.username} lost connection (${reason}). Waiting to reconnect...`, entry.id);
            } else {
                addSystemMessage(`Disconnected (${reason}). Reconnecting to chatroom...`);
            }
        }
        entry.announcedJoin = false;
        if (!state.isHost) scheduleReconnect(entry.id);
    }

    if (state.isHost) broadcastRoomRoster();
    renderUserList();
    updateRoomStatus();
    updateAggregatedPing();
    updateQueueStatusUI();
}

// ==========================================
// DATA CONNECTION MANAGEMENT
// ==========================================

function setupConnection(conn) {
    const entry = getOrCreatePeer(conn.peer);
    entry.left = false;
    clearConnectTimer(entry);

    if (entry.conn && entry.conn !== conn && !entry.conn.open) {
        try {
            entry.conn.close();
        } catch (e) {
            console.warn("Failed closing stale connection:", e);
        }
    }

    entry.conn = conn;
    renderUserList();

    console.log("Setting up connection:", conn.peer);

    // Prevent outgoing client connections from hanging forever in ICE checking
    if (!state.isHost && !conn.open) {
        entry.connectTimer = setTimeout(() => {
            entry.connectTimer = null;
            if (state.destroyed || entry.left || entry.conn !== conn || conn.open) return;
            console.warn("Connection attempt timed out for", entry.id);
            entry.conn = null;
            entry.rtt = null;
            try {
                conn.close();
            } catch (e) {
                // ignore
            }
            renderUserList();
            scheduleReconnect(entry.id);
        }, CONNECT_TIMEOUT);
    }

    conn.on("iceStateChanged", iceState => {
        console.log("ICE state:", iceState);

        if (entry.conn !== conn) return;

        if (iceState === "failed" || (iceState === "closed" && !conn.open)) {
            forceDisconnectAndReconnect(entry, `ICE ${iceState}`);
        }
    });

    conn.on("open", () => {
        console.log("P2P connection established");

        clearConnectTimer(entry);
        entry.hasConnectedOnce = true;
        entry.reconnectAttempts = 0;
        entry.lastPong = Date.now();
        entry.unansweredPings = 0;
        entry.awaitingPong = false;
        clearReconnectTimer(entry);

        // Close the QR modal automatically once connected
        closeQrModal();

        ensureHeartbeatRunning();
        sendPingToPeer(entry);

        safeSend(conn, {
            type: "hello",
            peerId: state.peer.id,
            username: getUsername(),
            timestamp: Date.now()
        });

        flushGlobalPendingQueue();
        flushPeerOutbox(entry);
        if (state.isHost) {
            broadcastRoomRoster();
        }
        updateRoomStatus();
        renderUserList();
        syncOutgoingMediaCalls();
    });

    conn.on("data", data => {
        if (!data || typeof data !== "object") return;

        // Heartbeat & P2P Ping
        if (data.type === "ping") {
            safeSend(conn, {
                type: "pong",
                sentAt: data.sentAt
            });
            return;
        }

        if (data.type === "pong") {
            entry.lastPong = Date.now();
            entry.unansweredPings = 0;
            entry.awaitingPong = false;
            if (typeof data.sentAt === "number") {
                entry.rtt = Math.max(0, Math.round(performance.now() - data.sentAt));
                updateAggregatedPing();
                renderUserList();
            }
            return;
        }

        // Handshake
        if (data.type === "hello") {
            entry.username = sanitizeUsername(data.username, entry.id);

            if (state.isHost) {
                if (!entry.announcedJoin) {
                    entry.announcedJoin = true;
                    broadcastSystemEvent(`${entry.username} joined the room`, entry.id);
                }
                broadcastRoomRoster();
            } else if (!entry.announcedJoin) {
                entry.announcedJoin = true;
                addSystemMessage(`Connected to relay host (${entry.username})`);
            }

            renderUserList();
            flushPeerOutbox(entry);
            syncOutgoingMediaCalls();
            return;
        }

        if (data.type === "room-users" && !state.isHost) {
            if (Array.isArray(data.users)) {
                state.roomUsers = data.users;
                renderUserList();
                pruneLeftPeerMediaFromRoster();
                syncOutgoingMediaCalls();
            }
            return;
        }

        if (data.type === "camera-stopped") {
            const stoppedPeerId = data.peerId || entry.id;
            if (state.isHost) {
                broadcastToOpenPeers({
                    type: "camera-stopped",
                    peerId: stoppedPeerId
                }, entry.id);
            }
            removeIncomingMediaCall(stoppedPeerId);
            return;
        }

        if (data.type === "system" && !state.isHost) {
            if (data.text) {
                addSystemMessage(data.text);
            }
            return;
        }

        if (data.type === "username-update") {
            const oldName = entry.username;
            entry.username = sanitizeUsername(data.username, entry.id);
            if (oldName !== entry.username) {
                if (state.isHost) {
                    broadcastSystemEvent(`${oldName} is now known as ${entry.username}`, entry.id);
                    broadcastRoomRoster();
                } else {
                    addSystemMessage(`${oldName} is now known as ${entry.username}`);
                }
            }
            renderUserList();
            return;
        }

        if (data.type === "leave") {
            if (!state.isHost) {
                // Host closed/reloaded: keep host entry and outbox so client reconnects automatically
                clearConnectTimer(entry);
                cleanupPeerMedia(entry.id);
                state.roomUsers = [];
                entry.conn = null;
                entry.rtt = null;
                entry.announcedJoin = false;
                markOutboxUnsent(entry);
                addSystemMessage("Relay host went offline. Waiting to reconnect...");
                renderUserList();
                updateRoomStatus();
                updateAggregatedPing();
                scheduleReconnect(entry.id);
                return;
            }

            entry.left = true;
            clearReconnectTimer(entry);
            cleanupPeerMedia(entry.id);
            broadcastSystemEvent(`${entry.username} left the room`, entry.id);

            if (entry.conn) {
                try {
                    entry.conn.close();
                } catch (e) {
                    // ignore
                }
            }

            state.peers.delete(entry.id);
            for (const [msgId, record] of state.sentMessages.entries()) {
                if (!record.ackedRecipients.has(entry.id)) {
                    record.totalRecipients.delete(entry.id);
                    updateSentMessageStatus(msgId);
                }
            }
            broadcastRoomRoster();
            renderUserList();
            updateRoomStatus();
            updateAggregatedPing();
            updateQueueStatusUI();
            return;
        }

        // Delivery ACK
        if (data.type === "ack") {
            handleMessageAck(entry, data.msgId);
            return;
        }

        // Chat message
        if (data.type === "chat") {
            if (data.id) {
                safeSend(conn, {
                    type: "ack",
                    msgId: data.id
                });

                if (state.seenMessageIds.has(data.id)) {
                    return;
                }
                state.seenMessageIds.add(data.id);
            }

            const senderLabel = sanitizeUsername(data.senderName || entry.username, entry.id);
            addMessage(senderLabel, data.message, { timestamp: data.timestamp });

            // Host relays every incoming client message to all other clients
            if (state.isHost) {
                relayChatMessage(entry.id, {
                    id: data.id,
                    message: data.message,
                    senderId: data.senderId || entry.id,
                    senderName: senderLabel,
                    timestamp: data.timestamp
                });
            }
            return;
        }
    });

    conn.on("close", () => {
        if (entry.conn !== conn) return;

        console.warn("P2P connection closed");

        clearConnectTimer(entry);
        entry.conn = null;
        entry.rtt = null;
        if (!state.isHost) state.roomUsers = [];
        markOutboxUnsent(entry);

        if (!entry.left) {
            if (entry.announcedJoin) {
                if (state.isHost) {
                    broadcastSystemEvent(`${entry.username} disconnected (messages will be queued)`, entry.id);
                } else {
                    addSystemMessage("Relay host disconnected (messages will be queued)");
                }
            }
            entry.announcedJoin = false;
            if (!state.isHost) scheduleReconnect(entry.id);
        }

        if (state.isHost) broadcastRoomRoster();
        renderUserList();
        updateRoomStatus();
        updateAggregatedPing();
        updateQueueStatusUI();
    });

    conn.on("error", error => {
        console.error("DataConnection error:", error);

        if (entry.conn === conn && !conn.open) {
            clearConnectTimer(entry);
            entry.conn = null;
            entry.rtt = null;
            if (!state.isHost) state.roomUsers = [];
            markOutboxUnsent(entry);
            if (!state.isHost && !entry.left) {
                scheduleReconnect(entry.id);
            }
        }

        renderUserList();
        updateRoomStatus();
        updateAggregatedPing();
    });
}

// ==========================================
// HEARTBEAT & P2P PING
// ==========================================

function sendPingToPeer(entry, fromVisibility = false) {
    if (!entry.conn || !entry.conn.open) return;

    if (!fromVisibility && entry.awaitingPong) {
        entry.unansweredPings = (entry.unansweredPings || 0) + 1;
    }

    if (entry.unansweredPings >= MAX_MISSED_PINGS) {
        forceDisconnectAndReconnect(entry, `No response to ${MAX_MISSED_PINGS} pings in a row`);
        return;
    }

    entry.awaitingPong = true;
    const ok = safeSend(entry.conn, {
        type: "ping",
        sentAt: performance.now(),
        timestamp: Date.now()
    });

    if (!ok) {
        forceDisconnectAndReconnect(entry, "Ping send failed");
    }
}

export function handleVisibilityChange() {
    if (document.hidden) return;
    const now = Date.now();
    for (const entry of state.peers.values()) {
        if (entry.conn && entry.conn.open) {
            entry.lastPong = now;
            entry.unansweredPings = 0;
            entry.awaitingPong = false;
            for (const item of entry.outbox) {
                if (item.sent) item.sentAt = now;
            }
            sendPingToPeer(entry, true);
        } else if (!state.isHost && !entry.left) {
            scheduleReconnect(entry.id);
        }
    }
}

function ensureHeartbeatRunning() {
    if (state.heartbeatTimer) return;

    state.heartbeatTimer = setInterval(() => {
        let hasOpen = false;
        for (const entry of state.peers.values()) {
            if (entry.conn && entry.conn.open) {
                hasOpen = true;
                if (checkMessageDeliveryTimeouts(entry)) continue;
                sendPingToPeer(entry);
            }
        }
        if (!hasOpen && state.peers.size === 0) {
            stopHeartbeat();
        }
    }, HEARTBEAT_INTERVAL);
}

export function stopHeartbeat() {
    if (state.heartbeatTimer) {
        clearInterval(state.heartbeatTimer);
        state.heartbeatTimer = null;
    }
}

// ==========================================
// AUTOMATIC P2P RECONNECTION
// ==========================================

export function scheduleReconnect(peerId) {
    if (state.isHost) return; // Clients always dial the Host; Host does not dial clients
    if (state.destroyed) return;
    if (!peerId) return;

    const entry = state.peers.get(peerId);
    if (!entry || entry.left) return;

    if (entry.reconnectTimer) return;

    if (entry.conn && entry.conn.open) return;

    const delay = Math.min(
        RECONNECT_BASE_DELAY * Math.pow(2, entry.reconnectAttempts),
        RECONNECT_MAX_DELAY
    );

    entry.reconnectAttempts++;

    console.log(`Reconnect attempt to ${peerId} in ${delay}ms`);

    entry.reconnectTimer = setTimeout(() => {
        entry.reconnectTimer = null;

        if (state.destroyed) return;
        if (entry.left || (entry.conn && entry.conn.open)) return;

        if (!state.peer || state.peer.destroyed || state.peer.disconnected || !state.peer.id) {
            retrySignaling();
            scheduleReconnect(peerId);
            return;
        }

        console.log("Attempting P2P reconnection to", peerId);
        updateRoomStatus();

        const conn = state.peer.connect(peerId, {
            reliable: true
        });

        setupConnection(conn);
    }, delay);
}

// ==========================================
// USERNAME MANAGEMENT
// ==========================================

export function applyUsername() {
    const name = getUsername();
    if (dom.usernameInput) {
        dom.usernameInput.value = name;
    }
    sessionStorage.setItem(USERNAME_STORAGE_KEY, name);

    if (state.isHost) {
        broadcastSystemEvent(`Host is now known as ${name}`);
        broadcastRoomRoster();
    } else {
        broadcastToOpenPeers({
            type: "username-update",
            username: name
        });
    }

    renderUserList();
    setStatus(`Nickname set to "${name}"`);
}

// Wire delivery failure callback cleanly without circular module imports
setDeliveryFailureHandler(forceDisconnectAndReconnect);
