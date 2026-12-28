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

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Content-Type': 'application/json',
};

export async function onRequestOptions() {
  return new Response(null, { headers: corsHeaders });
}

export async function onRequest(context) {
  if (context.request.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const env = context.env || {};
  const url = String(env.LIVEKIT_URL || env.LK_URL || 'wss://qunda-sik52ir4.livekit.cloud').trim();
  const apiKey = String(env.LIVEKIT_API_KEY || env.LK_API_KEY || 'APIpKMFVJdbQJNa').trim();
  const apiSecret = String(env.LIVEKIT_API_SECRET || env.LK_API_SECRET || '').trim();

  const missingKeys = [];
  if (!url) missingKeys.push('LIVEKIT_URL');
  if (!apiKey) missingKeys.push('LIVEKIT_API_KEY');
  if (!apiSecret) missingKeys.push('LIVEKIT_API_SECRET');

  if (missingKeys.length > 0) {
    return new Response(JSON.stringify({
      error: `Missing required configuration: ${missingKeys.join(', ')}. Configure LIVEKIT_URL in [vars] and LIVEKIT_API_KEY / LIVEKIT_API_SECRET as Cloudflare secrets.`,
      missingKeys,
    }), {
      status: 503,
      headers: corsHeaders,
    });
  }

  try {
    let body = {};
    if (context.request.method === 'POST') {
      body = await context.request.json().catch(() => ({}));
    } else {
      const search = new URL(context.request.url).searchParams;
      body = {
        room: search.get('room') || search.get('roomName'),
        identity: search.get('identity'),
        role: search.get('role'),
        roomSessionId: search.get('roomSessionId'),
      };
    }

    const room = String(body.room || body.roomName || '').trim();
    const identity = String(body.identity || '').trim();
    const isHost = body.role === 'host' || body.host === true;

    if (!room || !identity) {
      return new Response(JSON.stringify({ error: 'room and identity parameters are required.' }), {
        status: 400,
        headers: corsHeaders,
      });
    }

    const roomSessionId = String(body.roomSessionId || `session_${crypto.randomUUID()}`).trim();

    const now = Math.floor(Date.now() / 1000);
    const header = { alg: 'HS256', typ: 'JWT' };
    const payload = {
      iss: apiKey,
      sub: identity,
      nbf: now - 5,
      exp: now + 21600, // 6 hours
      video: {
        room: room,
        roomJoin: true,
        canPublish: true,
        canSubscribe: true,
      },
      metadata: JSON.stringify({ roomSessionId, role: isHost ? 'host' : 'viewer', active: true }),
    };

    const token = await signJwtHS256(header, payload, apiSecret);
    const livekitUrl = url.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');

    return new Response(JSON.stringify({
      url: livekitUrl,
      serverUrl: livekitUrl,
      token,
      room,
      roomName: room,
      roomSessionId,
      active: true,
      isLive: true,
    }), {
      status: 200,
      headers: corsHeaders,
    });
  } catch (error) {
    return new Response(JSON.stringify({ error: error?.message || 'Token generation failed.' }), {
      status: 500,
      headers: corsHeaders,
    });
  }
}
