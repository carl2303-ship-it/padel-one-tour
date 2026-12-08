import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { normalizePhone, phoneLookupCandidates } from "../_shared/phoneUtils.ts";
import { findPlayerAccountUsingAuthUser, isProtectedAuthUser } from "../_shared/protectedAuthUsers.ts";
import { defaultPlayerPassword } from "../_shared/playerPassword.ts";

/**
 * Organizer manual registration of a new player: ensures a Padel1 Player account
 * (Supabase Auth + player_accounts with level/category) exists for the phone/email.
 * Existing accounts are reused as-is (password never changed; only blank
 * level/category are filled in).
 */

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const PLAYER_CATEGORIES = ["M1", "M2", "M3", "M4", "M5", "M6", "F1", "F2", "F3", "F4", "F5", "F6"];
const ACCOUNT_FIELDS = "id, name, email, phone_number, user_id, level, player_category, gender";

type AccountRow = {
  id: string;
  name: string;
  email: string | null;
  phone_number: string;
  user_id: string | null;
  level: number | null;
  player_category: string | null;
  gender: string | null;
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function findAccount(
  admin: SupabaseClient,
  phone: string,
  email: string,
): Promise<AccountRow | null> {
  const candidates = phoneLookupCandidates(phone);
  if (candidates.length) {
    const { data } = await admin
      .from("player_accounts")
      .select(ACCOUNT_FIELDS)
      .in("phone_number", candidates)
      .limit(1);
    if (data?.[0]) return data[0] as AccountRow;
  }
  const { data: byEmail } = await admin
    .from("player_accounts")
    .select(ACCOUNT_FIELDS)
    .ilike("email", email)
    .limit(1);
  return (byEmail?.[0] as AccountRow) ?? null;
}

async function findAuthUserByEmail(admin: SupabaseClient, email: string) {
  const perPage = 1000;
  for (let page = 1; page < 50; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error) throw error;
    const users = data?.users ?? [];
    const match = users.find((u) => (u.email || "").toLowerCase() === email);
    if (match) return match;
    if (users.length < perPage) return null;
  }
  return null;
}

async function createAuthUser(
  admin: SupabaseClient,
  email: string,
  password: string,
  phone: string,
  name: string,
) {
  const base = {
    email,
    password,
    email_confirm: true,
    user_metadata: { display_name: name, phone_number: phone },
  };
  let { data, error } = await admin.auth.admin.createUser({ ...base, phone });
  if (error && /phone/i.test(error.message)) {
    ({ data, error } = await admin.auth.admin.createUser(base));
  }
  if (error) throw new Error(error.message);
  return data.user!.id;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });
  if (req.method !== "POST") return json({ success: false, error: "Method not allowed" }, 405);

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const admin = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: authData } = token ? await admin.auth.getUser(token) : { data: { user: null } };
    const caller = authData?.user;
    if (!caller) return json({ success: false, error: "Sessão inválida" }, 401);

    const body = await req.json();
    const tournamentId = String(body.tournament_id || "");
    const name = String(body.name || "").trim();
    const email = String(body.email || "").trim().toLowerCase();
    const phone = normalizePhone(String(body.phone_number || ""));
    const category = String(body.player_category || "").trim().toUpperCase();
    const level = Number(body.level);

    if (!tournamentId || !name || !email || !body.phone_number) {
      return json({ success: false, error: "Nome, email, telefone e torneio são obrigatórios" }, 400);
    }
    if (!phone) return json({ success: false, error: "Telefone inválido (use o indicativo, ex. +351…)" }, 400);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return json({ success: false, error: "Email inválido" }, 400);
    }
    if (!PLAYER_CATEGORIES.includes(category)) {
      return json({ success: false, error: "Categoria inválida (M1–M6 / F1–F6)" }, 400);
    }
    if (!Number.isFinite(level) || level < 0.5 || level > 7) {
      return json({ success: false, error: "Nível inválido (0.5–7.0)" }, 400);
    }

    const { data: tournament } = await admin
      .from("tournaments")
      .select("id")
      .eq("id", tournamentId)
      .eq("user_id", caller.id)
      .maybeSingle();
    if (!tournament) return json({ success: false, error: "Sem permissão para este torneio" }, 403);

    const gender = category.startsWith("F") ? "female" : "male";
    const roundedLevel = Math.round(level * 100) / 100;

    const existing = await findAccount(admin, phone, email);
    if (existing) {
      // Fill blanks only; never overwrite an existing rating or password.
      // Level goes first: trg_auto_player_category rewrites the category on level updates.
      if (existing.level == null) {
        await admin.from("player_accounts").update({ level: roundedLevel }).eq("id", existing.id);
      }
      if (existing.level == null || existing.player_category == null) {
        await admin
          .from("player_accounts")
          .update({
            player_category: existing.player_category ?? category,
            gender: existing.gender ?? gender,
          })
          .eq("id", existing.id);
      }
      return json({
        success: true,
        isNew: false,
        accountId: existing.id,
        userId: existing.user_id,
        // No auth user yet: get-player-login-email creates it with the default password on first login.
        showCredentials: !existing.user_id,
      });
    }

    const password = defaultPlayerPassword(phone);
    let userId: string;
    let accountEmail = email;
    let showCredentials = true;

    const authUser = await findAuthUserByEmail(admin, email);
    if (authUser) {
      const protection = await isProtectedAuthUser(admin, authUser.id);
      const owner = await findPlayerAccountUsingAuthUser(admin, authUser.id);
      if (protection.protected || owner) {
        // Never attach a player to an organizer/club/admin login or another player's login.
        accountEmail = `${phone.replace(/\D/g, "")}@boostpadel.app`;
        userId = await createAuthUser(admin, accountEmail, password, phone, name);
      } else {
        userId = authUser.id;
        showCredentials = false;
      }
    } else {
      userId = await createAuthUser(admin, email, password, phone, name);
    }

    const { data: account, error: insertError } = await admin
      .from("player_accounts")
      .insert({
        phone_number: phone,
        user_id: userId,
        name,
        email: accountEmail,
        level: roundedLevel,
        player_category: category,
        gender,
      })
      .select(ACCOUNT_FIELDS)
      .single();

    if (insertError) {
      const raced = await findAccount(admin, phone, email);
      if (raced) {
        return json({ success: true, isNew: false, accountId: raced.id, userId: raced.user_id, showCredentials: false });
      }
      return json({ success: false, error: insertError.message }, 400);
    }

    const { data: role } = await admin
      .from("user_logo_settings")
      .select("id")
      .eq("user_id", userId)
      .maybeSingle();
    if (!role) {
      await admin.from("user_logo_settings").insert({ user_id: userId, role: "player", logo_url: null });
    }

    return json({
      success: true,
      isNew: true,
      accountId: account.id,
      userId,
      showCredentials,
    });
  } catch (error) {
    console.error("[organizer-create-player-account]", error);
    return json({ success: false, error: error instanceof Error ? error.message : String(error) }, 500);
  }
});
