// What the teacher's page and the student's page share about the live picture.

export const PICTURE = { width: 1280, height: 720, framesPerSecond: 10, maxBitrate: 800_000 };

export function connectionSettings(iceServers) {
  return { iceServers, bundlePolicy: 'max-bundle' };
}

export function waitForConnection(peer, milliseconds = 20_000) {
  return new Promise((resolve, reject) => {
    const finish = (settle, value) => {
      clearTimeout(timer);
      peer.removeEventListener('connectionstatechange', check);
      settle(value);
    };
    const check = () => {
      if (peer.connectionState === 'connected') finish(resolve);
      if (['failed', 'closed'].includes(peer.connectionState)) finish(reject, new Error('Could not connect.'));
    };
    const timer = setTimeout(() => finish(reject, new Error('Could not connect in time.')), milliseconds);
    peer.addEventListener('connectionstatechange', check);
    check();
  });
}

export async function receivedBytes(peer) {
  let bytes = 0;
  for (const stat of (await peer.getStats()).values()) {
    if (stat.type === 'inbound-rtp' && stat.kind === 'video') bytes += stat.bytesReceived || 0;
  }
  return bytes;
}

// Chrome's own window decides what is shared. It opens on "tab", because a tab
// shows the class nothing else, and it never offers ClassPilot's own tab.
export function chooseScreen() {
  return navigator.mediaDevices.getDisplayMedia({
    video: {
      displaySurface: 'browser',
      width: { max: PICTURE.width }, height: { max: PICTURE.height }, frameRate: { max: PICTURE.framesPerSecond },
    },
    audio: false,
    selfBrowserSurface: 'exclude',
    surfaceSwitching: 'include',
  });
}

export async function offerScreen(peer, track) {
  track.contentHint = 'detail'; // Text stays sharp; movement gives way.
  const transceiver = peer.addTransceiver(track, {
    direction: 'sendonly',
    sendEncodings: [{ maxBitrate: PICTURE.maxBitrate, maxFramerate: PICTURE.framesPerSecond }],
  });
  await peer.setLocalDescription(await peer.createOffer());
  return { offerSdp: peer.localDescription.sdp, mid: transceiver.mid };
}
