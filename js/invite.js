// ==========================================
// QR Code Modal & Clipboard Invite Helpers
// ==========================================

import { getBaseUrl } from "./config.js";
import { dom, state } from "./state.js";
import { setStatus } from "./ui.js";

export function openQrModal() {
    if (!state.peer || !state.peer.id) {
        setStatus("Peer ID not ready yet. Please wait...");
        return;
    }

    const baseUrl = getBaseUrl();
    const targetId = state.isHost ? state.peer.id : (state.hostPeerId || state.peer.id);
    const joinUrl = `${baseUrl}?join=${encodeURIComponent(targetId)}`;

    if (dom.qrUrlText) {
        dom.qrUrlText.textContent = joinUrl;

        // Warn if opened on localhost (external devices can't reach 'localhost')
        if (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1") {
            dom.qrUrlText.appendChild(document.createElement("br"));
            dom.qrUrlText.appendChild(document.createElement("br"));
            const warnSpan = document.createElement("span");
            warnSpan.style.color = "#ff9800";
            warnSpan.style.fontWeight = "bold";
            warnSpan.textContent =
                "⚠️ Warning: You are visiting via 'localhost'. Other devices cannot resolve this address. Use your local Wi-Fi IP (e.g., http://192.168.1.81:8001/) or your GitHub Pages URL instead.";
            dom.qrUrlText.appendChild(warnSpan);
        }
    }

    if (dom.qrcodeElement) {
        dom.qrcodeElement.innerHTML = "";
        state.qrCodeInstance = new QRCode(dom.qrcodeElement, {
            text: joinUrl,
            width: 220,
            height: 220,
            colorDark: "#000000",
            colorLight: "#ffffff",
            correctLevel: QRCode.CorrectLevel.M
        });
    }

    if (dom.qrModal) {
        dom.qrModal.classList.remove("hidden");
    }
}

export function closeQrModal() {
    if (dom.qrModal) {
        dom.qrModal.classList.add("hidden");
    }
}

export async function copyPeerId() {
    if (!state.peer || !state.peer.id) return;

    try {
        await navigator.clipboard.writeText(state.peer.id);
        setStatus("Peer ID copied!");
    } catch (error) {
        console.error("Clipboard error:", error);
        setStatus("Could not copy Peer ID");
    }
}

export async function copyInviteLink() {
    if (!state.peer || !state.peer.id) return;

    const targetId = state.isHost ? state.peer.id : (state.hostPeerId || state.peer.id);
    const inviteUrl = `${getBaseUrl()}?join=${encodeURIComponent(targetId)}`;

    try {
        await navigator.clipboard.writeText(inviteUrl);
        setStatus("Invite link copied! Open it in another browser to join.");
    } catch (error) {
        console.error("Clipboard error:", error);
        setStatus("Could not copy invite link");
    }
}
