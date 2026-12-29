import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { normalizePhone } from "./phoneUtils.ts";
import { isPlayerEligibleForCategory } from "./categoryEligibility.ts";
import {
  isStripeCheckoutUrl,
  resolveRegistrationRedirectUrl,
} from "./registrationRedirect.ts";
import {
  applyPercentDiscount,
  lookupTournamentDiscount,
  normalizeDiscountCode,
} from "../_shared/tournamentDiscount.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 200,
      headers: corsHeaders,
    });
  }

  try {
    const supabaseClient = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    );

    const {
      tournamentId,
      categoryId,
      isIndividual,
      teamName,
      player1,
      player2,
      existingTeamId,
      checkoutIdempotencyKey,
      clubTeamId,
      discountCode,
      previewDiscount,
    } = await req.json();

    if (!tournamentId) {
      throw new Error("Missing required fields");
    }

    if (!previewDiscount && !isIndividual && (!teamName || !player2)) {
      throw new Error("Team registrations require team name and two players");
    }

    let amount = 0;
    let description = isIndividual ? player1.name : teamName;

    const { data: tournament } = await supabaseClient
      .from("tournaments")
      .select(
        "user_id, registration_fee, member_price, non_member_price, name, registration_redirect_url, club_id, allow_club_payment, format",
      )
      .eq("id", tournamentId)
      .maybeSingle();

    if (!tournament) {
      throw new Error("Tournament not found");
    }

    // O dono do Stripe é sempre derivado do torneio, nunca de um ID vindo do
    // pedido do cliente — evita usar a secret_key de outro organizador.
    const organizerUserId = tournament.user_id;

    const { data: stripeSettings } = await supabaseClient
      .from("user_stripe_settings")
      .select("secret_key")
      .eq("user_id", organizerUserId)
      .maybeSingle();

    const wantsPreview = previewDiscount === true;
    const payAtClubOnly = tournament.allow_club_payment === true && !wantsPreview;

    // Torneio com pagamento no clube: não criar sessão Stripe
    if (payAtClubOnly) {
      return new Response(
        JSON.stringify({
          success: true,
          payAtClub: true,
          freeRegistration: false,
          message: "Pay at club — no online checkout",
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    if (!wantsPreview && !stripeSettings?.secret_key) {
      throw new Error("Tournament organizer has not configured Stripe");
    }

    let categoryName = tournament.name;
    let catRegFee = null;
    let catMemberPrice = null;
    let catNonMemberPrice = null;

    let categoryEligibility: {
      name: string;
      accepted_levels: string[] | null;
      min_level: number | null;
      max_level: number | null;
    } | null = null;

    if (categoryId) {
      const { data: category } = await supabaseClient
        .from("tournament_categories")
        .select("registration_fee, member_price, non_member_price, name, accepted_levels, min_level, max_level")
        .eq("id", categoryId)
        .maybeSingle();

      if (category) {
        catRegFee = category.registration_fee;
        catMemberPrice = category.member_price;
        catNonMemberPrice = category.non_member_price;
        categoryName = category.name;
        categoryEligibility = {
          name: category.name,
          accepted_levels: category.accepted_levels ?? null,
          min_level: category.min_level != null ? Number(category.min_level) : null,
          max_level: category.max_level != null ? Number(category.max_level) : null,
        };
      }
    }

    const assertPhoneEligible = async (
      player: { name?: string; phone?: string } | null | undefined,
      label: string,
    ) => {
      if (!categoryEligibility || !player?.phone) return;
      const normalized = normalizePhone(player.phone);
      if (!normalized) {
        throw new Error(`${label} tem de ter telefone e conta Padel1 com nível/categoria para esta categoria.`);
      }
      const { data: account } = await supabaseClient
        .from("player_accounts")
        .select("id, name, player_category, level")
        .eq("phone_number", normalized)
        .maybeSingle();
      if (!account) {
        throw new Error(
          `${player.name || label} tem de ter conta Padel1 com nível e categoria definidos para esta categoria.`,
        );
      }
      if (
        !isPlayerEligibleForCategory(categoryEligibility, {
          player_category: account.player_category,
          level: account.level != null ? Number(account.level) : null,
        })
      ) {
        throw new Error(
          `${account.name || player.name || label} não é elegível para a categoria ${categoryEligibility.name}.`,
        );
      }
    };

    await assertPhoneEligible(player1, "Jogador 1");
    if (!isIndividual) {
      await assertPhoneEligible(player2, "Parceiro");
    }

    const mp = Number(catMemberPrice) || Number(tournament.member_price) || 0;
    const nmp = Number(catNonMemberPrice) || Number(tournament.non_member_price) || 0;
    const regFee = Number(catRegFee) || Number(tournament.registration_fee) || 0;

    const checkIsMember = async (phone: string): Promise<boolean> => {
      if (!phone || !tournament.club_id) return false;
      const normalized = normalizePhone(phone);
      const { data: club } = await supabaseClient
        .from("clubs")
        .select("owner_id")
        .eq("id", tournament.club_id)
        .maybeSingle();
      if (!club) return false;
      const { data: membership } = await supabaseClient
        .from("member_subscriptions")
        .select("id")
        .eq("club_owner_id", club.owner_id)
        .eq("member_phone", normalized)
        .eq("status", "active")
        .limit(1)
        .maybeSingle();
      return !!membership;
    };

    const getFeeForPlayer = (isMember: boolean): number => {
      if (isMember && mp) return mp;
      if (!isMember && nmp) return nmp;
      return nmp || mp || regFee || 0;
    };

    const p1Member = await checkIsMember(player1.phone);
    const p1Fee = getFeeForPlayer(p1Member);
    let totalFee = p1Fee;

    if (!isIndividual) {
      const p2Member = player2?.phone ? await checkIsMember(player2.phone) : false;
      const p2Fee = getFeeForPlayer(p2Member);
      totalFee += p2Fee;
    }

    if (totalFee > 0) {
      amount = Math.round(totalFee * 100);
      description = isIndividual ? `${player1.name} - ${categoryName}` : `${teamName} - ${categoryName}`;
    }

    const originalAmountEuros = totalFee;
    let appliedDiscount: {
      id: string;
      code: string;
      percent: number;
    } | null = null;
    const normalizedCode = normalizeDiscountCode(discountCode);

    if (normalizedCode) {
      if (totalFee <= 0) {
        throw new Error("Este torneio não tem valor de inscrição para aplicar um código.");
      }
      const found = await lookupTournamentDiscount(supabaseClient, {
        code: normalizedCode,
        tournamentId,
        organizerUserId,
      });
      if ("error" in found) {
        throw new Error(found.error);
      }
      const percent = Number(found.row.discount_percent) || 0;
      totalFee = applyPercentDiscount(totalFee, percent);
      amount = Math.round(totalFee * 100);
      appliedDiscount = {
        id: found.row.id,
        code: found.row.code,
        percent,
      };
      description = `${description} (${found.row.code} −${percent}%)`;
    }

    if (wantsPreview) {
      return new Response(
        JSON.stringify({
          success: true,
          preview: true,
          originalAmount: originalAmountEuros,
          amount: totalFee,
          discountPercent: appliedDiscount?.percent || 0,
          discountCode: appliedDiscount?.code || null,
          freeRegistration: totalFee <= 0,
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    if (amount === 0) {
      if (appliedDiscount) {
        const { data: redeemed } = await supabaseClient.rpc("redeem_tournament_discount_code", {
          p_code_id: appliedDiscount.id,
        });
        if (redeemed !== true) {
          throw new Error("Este código de desconto já atingiu o limite de utilizações.");
        }
        await supabaseClient.from("tournament_discount_redemptions").insert({
          code_id: appliedDiscount.id,
          tournament_id: tournamentId,
          player_phone: player1?.phone || null,
          status: "redeemed",
          original_amount: originalAmountEuros,
          discounted_amount: 0,
          redeemed_at: new Date().toISOString(),
        });
      }
      return new Response(
        JSON.stringify({
          success: true,
          freeRegistration: true,
          message: "No payment required",
          discountCode: appliedDiscount?.code || null,
        }),
        {
          headers: {
            ...corsHeaders,
            "Content-Type": "application/json",
          },
        },
      );
    }

    const stripe = (await import("npm:stripe@14")).default(stripeSettings.secret_key);

    const origin = req.headers.get("origin") || "https://padel1.app";
    const successRedirectUrl = resolveRegistrationRedirectUrl(tournament.registration_redirect_url);
    const cancelBase = /boostpadel|boospadel/i.test(origin) ? "https://padel1.app" : origin;

    const session = await stripe.checkout.sessions.create(
      {
        line_items: [
          {
            price_data: {
              currency: "eur",
              product_data: {
                name: "Tournament Registration",
                description: description,
              },
              unit_amount: amount,
            },
            quantity: 1,
          },
        ],
        mode: "payment",
        success_url: tournament.format === "club_tournament"
          ? `${(/tour\.padel1\.app|padel-one-tour|localhost|127\.0\.0\.1/i.test(origin) ? origin : "https://tour.padel1.app").replace(/\/$/, "")}/?register=${tournamentId}&payment=success&phone=${encodeURIComponent(player1.phone || "")}&team=${encodeURIComponent(clubTeamId || "")}&session_id={CHECKOUT_SESSION_ID}`
          : `${successRedirectUrl}?payment=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${cancelBase}?payment=cancelled`,
        metadata: {
          tournamentId,
          categoryId: categoryId || "",
          isIndividual: isIndividual ? "true" : "false",
          teamName: teamName || "",
          player1Name: player1.name,
          player1Email: player1.email,
          player1Phone: player1.phone || "",
          player2Name: player2?.name || "",
          player2Email: player2?.email || "",
          player2Phone: player2?.phone || "",
          organizerUserId,
          existingTeamId: existingTeamId || "",
          clubTeamId: clubTeamId || "",
          discountCode: appliedDiscount?.code || "",
          discountCodeId: appliedDiscount?.id || "",
          discountPercent: appliedDiscount ? String(appliedDiscount.percent) : "",
          originalAmount: String(originalAmountEuros),
        },
      },
      checkoutIdempotencyKey ? { idempotencyKey: checkoutIdempotencyKey } : undefined,
    );

    if (appliedDiscount) {
      await supabaseClient.from("tournament_discount_redemptions").insert({
        code_id: appliedDiscount.id,
        tournament_id: tournamentId,
        stripe_checkout_session_id: session.id,
        player_phone: player1?.phone || null,
        status: "pending",
        original_amount: originalAmountEuros,
        discounted_amount: totalFee,
      });
    }

    const sessionUrl = session.url || null;
    if (!isStripeCheckoutUrl(sessionUrl)) {
      throw new Error("Stripe checkout URL inválida (esperado checkout.stripe.com)");
    }

    return new Response(
      JSON.stringify({
        success: true,
        sessionId: session.id,
        url: sessionUrl,
      }),
      {
        headers: {
          ...corsHeaders,
          "Content-Type": "application/json",
        },
      },
    );
  } catch (error) {
    return new Response(
      JSON.stringify({
        success: false,
        error: (error as Error).message,
      }),
      {
        status: 400,
        headers: {
          ...corsHeaders,
          "Content-Type": "application/json",
        },
      },
    );
  }
});
