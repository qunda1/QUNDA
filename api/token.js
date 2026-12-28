function base64url(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signJwtHS256(header, payload, secretStr) {
  const encoder = new TextEncoder();
  const secretBytes = encoder.encode(secretStr);
  const key = await crypto.subtle.importKey(
    'raw',
    secretBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const encodedHeader = base64url(JSON.stringify(header));
  const encodedPayload = base64url(JSON.stringify(payload));
  const dataToSign = encoder.encode(`${encodedHeader}.${encodedPayload}`);
  const signatureBuffer = await crypto.subtle.sign('HMAC', key, dataToSign);
  const encodedSignature = base64url(signatureBuffer);
  return `${encodedHeader}.${encodedPayload}.${encodedSignature}`;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const url = String(process.env.LIVEKIT_URL || process.env.LK_URL || 'wss://qunda-sik52ir4.livekit.cloud').trim();
  const apiKey = String(process.env.LIVEKIT_API_KEY || process.env.LK_API_KEY || 'APIpKMFVJdbQJNa').trim();
  const apiSecret = String(process.env.LIVEKIT_API_SECRET || process.env.LK_API_SECRET || '').trim();

  const missingKeys = [];
  if (!url) missingKeys.push('LIVEKIT_URL');
  if (!apiKey) missingKeys.push('LIVEKIT_API_KEY');
  if (!apiSecret) missingKeys.push('LIVEKIT_API_SECRET');

  if (missingKeys.length > 0) {
    return res.status(503).json({
      error: `Missing required configuration: ${missingKeys.join(', ')}.`,
      missingKeys,
    });
  }

  try {
    const body = req.body || {};
    const room = String(body.room || req.query?.room || body.roomName || '').trim();
    const identity = String(body.identity || req.query?.identity || '').trim();
    const isHost = body.role === 'host' || body.host === true;

    if (!room || !identity) {
      return res.status(400).json({ error: 'room and identity are required.' });
    }

    const roomSessionId = String(body.roomSessionId || `session_${crypto.randomUUID()}`).trim();

    const now = Math.floor(Date.now() / 1000);
    const header = { alg: 'HS256', typ: 'JWT' };
    const payload = {
      iss: apiKey,
      sub: identity,
      nbf: now - 5,
      exp: now + 21600,
      video: {
        room,
        roomJoin: true,
        canPublish: true,
        canSubscribe: true,
      },
      metadata: JSON.stringify({ roomSessionId, role: isHost ? 'host' : 'viewer', active: true }),
    };

    const token = await signJwtHS256(header, payload, apiSecret);
    const livekitUrl = url.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');

    return res.status(200).json({
      url: livekitUrl,
      serverUrl: livekitUrl,
      token,
      room,
      roomName: room,
      roomSessionId,
      active: true,
      isLive: true,
    });
  } catch (error) {
    return res.status(500).json({ error: error?.message || 'Token generation failed.' });
  }
}
