// ==========================================
// Messaging, Outbox Queue, ACKs & Host Relay
// ==========================================

import { MESSAGE_ACK_TIMEOUT } from "./config.js";
import { dom, state } from "./state.js";
import {
    setStatus,
    getUsername,
    addMessage,
    addSystemMessage,
    renderUserList,
    updateQueueStatusUI
} from "./ui.js";

let onDeliveryFailure = null;

export function setDeliveryFailureHandler(handler) {
    onDeliveryFailure = handler;
}

export function safeSend(conn, payload) {
    if (!conn || !conn.open) return false;
    try {
        conn.send(payload);
        return true;
    } catch (err) {
        console.warn("DataConnection send failed:", err);
        return false;
    }
}

export function broadcastToOpenPeers(payload, excludePeerId = null) {
    for (const entry of state.peers.values()) {
        if (entry.id !== excludePeerId && entry.conn && entry.conn.open) {
            try {
                entry.conn.send(payload);
            } catch (e) {
                console.warn("Broadcast failed to", entry.id, e);
            }
        }
    }
}

export function broadcastSystemEvent(text, excludePeerId = null) {
    addSystemMessage(text);
    if (state.isHost) {
        broadcastToOpenPeers({ type: "system", text }, excludePeerId);
    }
}

export function markOutboxUnsent(entry) {
    for (const item of entry.outbox) {
        item.sent = false;
        delete item.sentAt;
    }
}

export function flushGlobalPendingQueue() {
    if (state.globalPendingQueue.length === 0) return;

    const activePeers = Array.from(state.peers.values()).filter(e => !e.left);
    if (activePeers.length === 0) return;

    const queued = state.globalPendingQueue.splice(0);
    for (const item of queued) {
        const record = state.sentMessages.get(item.id);
        for (const entry of activePeers) {
            if (record) record.totalRecipients.add(entry.id);
            entry.outbox.push({
                id: item.id,
                message: item.message,
                senderId: (item.senderId && item.senderId !== "pending") ? item.senderId : state.peer.id,
                senderName: item.senderName || getUsername(),
                timestamp: item.timestamp,
                sent: false
            });
        }
        updateSentMessageStatus(item.id);
    }

    for (const entry of activePeers) {
        flushPeerOutbox(entry);
    }
    updateQueueStatusUI();
}

export function flushPeerOutbox(entry) {
    if (!entry.conn || !entry.conn.open || entry.outbox.length === 0) return;

    for (const item of entry.outbox) {
        if (item.sent) continue;

        const senderId = item.senderId && item.senderId !== "pending" ? item.senderId : state.peer.id;
        const ok = safeSend(entry.conn, {
            type: "chat",
            id: item.id,
            message: item.message,
            senderId,
            senderName: item.senderName || getUsername(),
            timestamp: item.timestamp
        });

        if (ok) {
            item.sent = true;
            item.sentAt = Date.now();
        } else {
            item.sent = false;
            if (onDeliveryFailure) {
                onDeliveryFailure(entry, "Message delivery failed");
            }
            return;
        }
    }

    renderUserList();
}

export function checkMessageDeliveryTimeouts(entry) {
    if (!entry.conn || !entry.conn.open || entry.outbox.length === 0) return false;

    const now = Date.now();
    const timedOut = entry.outbox.some(
        item => item.sent && typeof item.sentAt === "number" && now - item.sentAt >= MESSAGE_ACK_TIMEOUT
    );

    if (timedOut) {
        if (onDeliveryFailure) {
            onDeliveryFailure(entry, "Message delivery timed out (no ACK)");
        }
        return true;
    }
    return false;
}

export function handleMessageAck(entry, msgId) {
    if (!msgId) return;

    entry.outbox = entry.outbox.filter(item => item.id !== msgId);

    const record = state.sentMessages.get(msgId);
    if (record) {
        record.ackedRecipients.add(entry.id);
        updateSentMessageStatus(msgId);
    }

    renderUserList();
    updateQueueStatusUI();
}

export function updateSentMessageStatus(msgId) {
    const record = state.sentMessages.get(msgId);
    if (!record || !record.statusEl) return;

    const total = record.totalRecipients.size;
    const acked = record.ackedRecipients.size;

    record.statusEl.classList.remove("queued", "delivered");

    if (total === 0) {
        record.statusEl.classList.add("queued");
        record.statusEl.textContent = "[Queued: waiting for users]";
    } else if (acked >= total) {
        record.statusEl.classList.add("delivered");
        record.statusEl.textContent = total > 1 ? `[Delivered ${acked}/${total}]` : "[Delivered]";
    } else {
        record.statusEl.classList.add("queued");
        record.statusEl.textContent = `[Buffered ${acked}/${total}]`;
    }
}

export function relayChatMessage(originPeerId, chatPayload) {
    if (!state.isHost) return;

    for (const entry of state.peers.values()) {
        if (entry.id === originPeerId || entry.left) continue;

        entry.outbox.push({
            id: chatPayload.id,
            message: chatPayload.message,
            senderId: chatPayload.senderId,
            senderName: chatPayload.senderName,
            timestamp: chatPayload.timestamp,
            sent: false
        });
        flushPeerOutbox(entry);
    }
    updateQueueStatusUI();
}

export function sendMessage() {
    if (!dom.messageInput) return;

    const text = dom.messageInput.value.trim();
    if (!text) return;

    if ((!state.peer || !state.peer.id) && state.peers.size === 0) {
        setStatus("PeerJS is not ready yet");
        return;
    }

    const localPeerId = (state.peer && state.peer.id) || "pending";
    const msgId = `${localPeerId}-${++state.messageCounter}-${Date.now()}`;
    const timestamp = Date.now();
    const statusEl = addMessage(`YOU (${getUsername()})`, text, {
        timestamp,
        isSelf: true,
        initialStatus: "[Queued]"
    });

    const activeTargets = Array.from(state.peers.values()).filter(e => !e.left);
    const totalSet = new Set();

    if (activeTargets.length === 0) {
        state.globalPendingQueue.push({
            id: msgId,
            message: text,
            senderId: localPeerId,
            senderName: getUsername(),
            timestamp
        });
    } else {
        for (const entry of activeTargets) {
            totalSet.add(entry.id);
            entry.outbox.push({
                id: msgId,
                message: text,
                senderId: localPeerId,
                senderName: getUsername(),
                timestamp,
                sent: false
            });
        }
    }

    state.sentMessages.set(msgId, {
        totalRecipients: totalSet,
        ackedRecipients: new Set(),
        statusEl
    });

    for (const entry of activeTargets) {
        flushPeerOutbox(entry);
    }

    updateSentMessageStatus(msgId);
    updateQueueStatusUI();
    dom.messageInput.value = "";
}
