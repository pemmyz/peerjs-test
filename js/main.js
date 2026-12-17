import { USERNAME_STORAGE_KEY } from "./config.js";
import { dom, state } from "./state.js";
import {
    setStatus,
    measureServerPing,
    stopServerPing,
    updatePingUI,
    renderUserList
} from "./ui.js";
import {
    sendMessage,
    broadcastToOpenPeers
} from "./messaging.js";
import {
    initializePeer,
    connectToPlayer,
    createNewRoom,
    applyUsername,
    retrySignaling,
    scheduleReconnect,
    stopHeartbeat,
    clearReconnectTimer,
    clearConnectTimer,
    handleVisibilityChange
} from "./connection.js";
import {
    toggleCamera,
    toggleMic,
    toggleVideo,
    updateMediaControlsUI,
    stopLocalMedia,
    closeAllMediaCalls,
    exitVideoFullscreen,
    handleFullscreenChange
} from "./media.js";
import {
    openQrModal,
    closeQrModal,
    copyPeerId,
    copyInviteLink
} from "./invite.js";

// Restore per-tab/per-browser nickname if previously set
const savedUsername = sessionStorage.getItem(USERNAME_STORAGE_KEY);
if (savedUsername && dom.usernameInput) {
    dom.usernameInput.value = savedUsername;
}

// ==========================================
// WEBCAM & FULLSCREEN CONTROLS
// ==========================================

if (dom.toggleCameraBtn) dom.toggleCameraBtn.onclick = toggleCamera;
if (dom.toggleMicBtn) dom.toggleMicBtn.onclick = toggleMic;
if (dom.toggleVideoBtn) dom.toggleVideoBtn.onclick = toggleVideo;
if (dom.exitFullscreenBtn) dom.exitFullscreenBtn.onclick = exitVideoFullscreen;
document.addEventListener("fullscreenchange", handleFullscreenChange);

// ==========================================
// QR CODE & INVITE CONTROLS
// ==========================================

if (dom.showQrBtn) dom.showQrBtn.onclick = openQrModal;
if (dom.closeQrBtn) dom.closeQrBtn.onclick = closeQrModal;

if (dom.qrModal) {
    dom.qrModal.addEventListener("click", event => {
        if (event.target === dom.qrModal) {
            closeQrModal();
        }
    });
}

if (dom.copyIdBtn) dom.copyIdBtn.onclick = copyPeerId;
if (dom.copyInviteBtn) dom.copyInviteBtn.onclick = copyInviteLink;

// ==========================================
// USERNAME & CHAT CONTROLS
// ==========================================

if (dom.saveUsernameBtn) dom.saveUsernameBtn.onclick = applyUsername;

if (dom.usernameInput) {
    dom.usernameInput.addEventListener("keydown", event => {
        if (event.key === "Enter") {
            applyUsername();
        }
    });
}

if (dom.sendBtn) dom.sendBtn.onclick = sendMessage;

if (dom.messageInput) {
    dom.messageInput.addEventListener("keydown", event => {
        if (event.key === "Enter") {
            sendMessage();
        }
    });
}

// ==========================================
// CONNECT & NEW ROOM CONTROLS
// ==========================================

if (dom.connectBtn) {
    dom.connectBtn.onclick = () => {
        connectToPlayer(dom.remoteId.value);
    };
}

if (dom.newRoomBtn) dom.newRoomBtn.onclick = createNewRoom;

// ==========================================
// NETWORK, VISIBILITY & PAGE CLEANUP
// ==========================================

document.addEventListener("visibilitychange", handleVisibilityChange);

window.addEventListener("online", () => {
    console.log("Internet connection restored");

    measureServerPing();

    if (!state.peer || state.peer.destroyed || state.peer.disconnected) {
        retrySignaling();
    }

    if (!state.isHost) {
        for (const entry of state.peers.values()) {
            if ((!entry.conn || !entry.conn.open) && !entry.left) {
                scheduleReconnect(entry.id);
            }
        }
    }
});

window.addEventListener("offline", () => {
    console.warn("Internet connection lost");
    setStatus("Internet disconnected...");
    updatePingUI(dom.serverPingEl, null);
    updatePingUI(dom.playerPingEl, null);
    renderUserList();
});

window.addEventListener("beforeunload", () => {
    state.destroyed = true;

    broadcastToOpenPeers({
        type: "leave",
        peerId: state.peer ? state.peer.id : null
    });

    stopLocalMedia(false);
    closeAllMediaCalls();
    stopHeartbeat();
    stopServerPing();

    for (const entry of state.peers.values()) {
        clearReconnectTimer(entry);
        clearConnectTimer(entry);
    }

    if (state.signalingRetryTimer) {
        clearTimeout(state.signalingRetryTimer);
        state.signalingRetryTimer = null;
    }

    if (state.peer && !state.peer.destroyed) {
        state.peer.destroy();
    }
});

// ==========================================
// START
// ==========================================

updateMediaControlsUI();
initializePeer();
