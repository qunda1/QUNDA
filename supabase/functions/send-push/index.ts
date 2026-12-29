// Supabase Edge Function: send-push
// Sends push notifications via Firebase Cloud Messaging (FCM) HTTP v1 API
// including unread_count in data payload for app badge updates.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createSign, KEYUTIL } from "https://deno.land/x/djwt@v2.8/mod.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

async function getAccessToken(serviceAccount: { client_email: string; private_key: string; token_uri: string; project_id: string }) {
  const header = { alg: "RS256", typ: "JWT" };
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: serviceAccount.token_uri || "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  };

  const keyObj = KEYUTIL.getKey(serviceAccount.private_key);
  const jwt = await createSign({ alg: "RS256", typ: "JWT" }, header, payload, keyObj);

  const res = await fetch(serviceAccount.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });

  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(`Google OAuth token exchange failed: ${JSON.stringify(data)}`);
  }
  return data.access_token;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Unauthorized: Missing Authorization header" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const serviceAccountJson = Deno.env.get("FIREBASE_SERVICE_ACCOUNT_JSON");
    if (!serviceAccountJson) {
      throw new Error("Server configuration error: FIREBASE_SERVICE_ACCOUNT_JSON secret is missing.");
    }
    const serviceAccount = JSON.parse(serviceAccountJson);

    const { fcm_token, title, body, data, unread_count } = await req.json();
    if (!fcm_token || !title || !body) {
      return new Response(JSON.stringify({ error: "Bad Request: Missing required fields (fcm_token, title, body)" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const accessToken = await getAccessToken(serviceAccount);

    const fcmPayload = {
      message: {
        token: fcm_token,
        notification: { title, body },
        data: {
          ...(data || {}),
          unread_count: String(unread_count || 1),
        },
        android: {
          priority: "HIGH",
          notification: {
            channel_id: "qunda_alerts",
            sound: "default",
            notification_count: Number(unread_count || 1),
          },
        },
      },
    };

    const fcmRes = await fetch(`https://fcm.googleapis.com/v1/projects/${serviceAccount.project_id}/messages:send`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(fcmPayload),
    });

    const fcmResult = await fcmRes.json();

    if (!fcmRes.ok) {
      const errorCode = fcmResult?.error?.details?.[0]?.errorCode || fcmResult?.error?.status;
      if (fcmRes.status === 404 || errorCode === "UNREGISTERED" || errorCode === "NOT_FOUND") {
        return new Response(JSON.stringify({ error: "UNREGISTERED", details: fcmResult }), {
          status: 404,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      throw new Error(`FCM API error: ${JSON.stringify(fcmResult)}`);
    }

    return new Response(JSON.stringify({ success: true, result: fcmResult }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
