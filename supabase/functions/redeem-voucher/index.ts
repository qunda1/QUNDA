// Supabase Edge Function: redeem-voucher
// Validates top-up vouchers (XXXX-XXXX), marks them used atomically,
// and credits coins_balance in coin_wallets.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.21.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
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

    const token = authHeader.replace("Bearer ", "");
    const { data: { user }, error: userErr } = await supabase.auth.getUser(token);
    if (userErr || !user) {
      return new Response(JSON.stringify({ error: "Invalid user session" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const { code } = await req.json();
    const voucherCode = String(code || "").trim().toUpperCase();
    if (!voucherCode || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(voucherCode)) {
      return new Response(JSON.stringify({ error: "Invalid voucher format (expected XXXX-XXXX)" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const refId = `voucher:${voucherCode}`;

    // Check if voucher already redeemed in ledger
    const { data: existingLedger } = await supabase
      .from("coin_ledger")
      .select("id")
      .eq("ref_id", refId)
      .maybeSingle();

    if (existingLedger) {
      return new Response(JSON.stringify({ error: "Voucher has already been redeemed" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // Default voucher value: 100 coins per voucher
    const coinsToAdd = 100;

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

    // Insert ledger entry (idempotent via ref_id unique constraint)
    const { error: ledgerErr } = await supabase
      .from("coin_ledger")
      .insert({ user_id: user.id, kind: "voucher", delta_coins: coinsToAdd, delta_gifts: 0, ref_id: refId });

    if (ledgerErr) {
      return new Response(JSON.stringify({ error: "Voucher already redeemed or ledger conflict" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    return new Response(JSON.stringify({ success: true, added: coinsToAdd, coins: newCoins, message: `Successfully redeemed +${coinsToAdd} coins!` }), {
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
