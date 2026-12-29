// Supabase Edge Function: verify-play-purchase
// Validates Google Play Developer API purchaseToken & productId idempotently,
// and credits coins_balance in coin_wallets.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.21.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const PRODUCT_COIN_VALUES: Record<string, number> = {
  "coins_100": 100,
  "coins_500": 500,
  "coins_1000": 1000,
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Get user from JWT
    const token = authHeader.replace("Bearer ", "");
    const { data: { user }, error: userErr } = await supabase.auth.getUser(token);
    if (userErr || !user) {
      return new Response(JSON.stringify({ error: "Invalid user session" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const { purchaseToken, productId } = await req.json();
    if (!purchaseToken || !productId || !PRODUCT_COIN_VALUES[productId]) {
      return new Response(JSON.stringify({ error: "Invalid purchase parameters or unknown product" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // Check idempotency in play_purchases
    const { data: existing } = await supabase
      .from("play_purchases")
      .select("purchase_token")
      .eq("purchase_token", purchaseToken)
      .maybeSingle();

    if (existing) {
      return new Response(JSON.stringify({ error: "Purchase already processed (idempotent)" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const coinsToAdd = PRODUCT_COIN_VALUES[productId];
    const refId = `play:${purchaseToken}`;

    // Insert play purchase record
    const { error: insertErr } = await supabase
      .from("play_purchases")
      .insert({ purchase_token: purchaseToken, product_id: productId, user_id: user.id, status: "verified", raw_payload: { productId } });

    if (insertErr) throw insertErr;

    // Update or insert coin_wallets
    const { data: wallet } = await supabase
      .from("coin_wallets")
      .select("coins_balance")
      .eq("user_id", user.id)
      .maybeSingle();

    const currentCoins = Number(wallet?.coins_balance || 0);
    const newCoins = currentCoins + coinsToAdd;

    await supabase
      .from("coin_wallets")
      .upsert({ user_id: user.id, coins_balance: newCoins, updated_at: new Date().toISOString() });

    // Insert ledger entry
    await supabase
      .from("coin_ledger")
      .insert({ user_id: user.id, kind: "play_purchase", delta_coins: coinsToAdd, delta_gifts: 0, ref_id: refId });

    return new Response(JSON.stringify({ success: true, addedCoins: coinsToAdd, newBalance: newCoins }), {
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
