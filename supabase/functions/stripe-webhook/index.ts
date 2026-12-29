import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import { normalizePhone as normalizePhoneDigits } from "../_shared/phoneUtils.ts";
import { isPlayerEligibleForCategory } from "../_shared/categoryEligibility.ts";

async function redeemTournamentDiscount(
  supabase: ReturnType<typeof createClient>,
  session: { id: string; metadata?: Record<string, string> | null },
) {
  const metadata = session.metadata || {};
  const codeId = metadata.discountCodeId;
  if (!codeId) return;

  const { data: existing } = await supabase
    .from("tournament_discount_redemptions")
    .select("id, status")
    .eq("stripe_checkout_session_id", session.id)
    .maybeSingle();

  if (existing?.status === "redeemed") return;

  const { data: redeemed } = await supabase.rpc("redeem_tournament_discount_code", {
    p_code_id: codeId,
  });
  if (redeemed !== true && existing?.status !== "pending") {
    console.error(`Discount code ${codeId} could not be redeemed for session ${session.id}`);
  }

  if (existing?.id) {
    await supabase
      .from("tournament_discount_redemptions")
      .update({
        status: "redeemed",
        redeemed_at: new Date().toISOString(),
      })
      .eq("id", existing.id);
  } else if (metadata.tournamentId) {
    await supabase.from("tournament_discount_redemptions").insert({
      code_id: codeId,
      tournament_id: metadata.tournamentId,
      stripe_checkout_session_id: session.id,
      player_phone: metadata.player1Phone || null,
      status: "redeemed",
      original_amount: Number(metadata.originalAmount || 0),
      discounted_amount: 0,
      redeemed_at: new Date().toISOString(),
    });
  }
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey, stripe-signature",
};

function normalizePhone(phone: string | null | undefined): string {
  if (!phone) return "";
  return normalizePhoneDigits(phone);
}

/** Liga `players` ao `player_accounts` por telefone (user_id + player_account_id). */
async function buildTournamentPlayerRow(
  supabase: ReturnType<typeof createClient>,
  tournamentId: string,
  categoryId: string | null,
  name: string,
  email: string | null | undefined,
  phone: string | null | undefined,
) {
  const normalized = normalizePhone(phone || undefined);
  let user_id: string | null = null;
  let player_account_id: string | null = null;
  if (normalized) {
    const { data: acc } = await supabase
      .from("player_accounts")
      .select("id, name, user_id, player_category, level")
      .eq("phone_number", normalized)
      .maybeSingle();
    if (acc) {
      player_account_id = acc.id;
      user_id = acc.user_id ?? null;

      if (categoryId) {
        const { data: category } = await supabase
          .from("tournament_categories")
          .select("name, accepted_levels, min_level, max_level")
          .eq("id", categoryId)
          .maybeSingle();
        if (category && !isPlayerEligibleForCategory({
          name: category.name,
          accepted_levels: category.accepted_levels ?? null,
          min_level: category.min_level != null ? Number(category.min_level) : null,
          max_level: category.max_level != null ? Number(category.max_level) : null,
        }, {
          player_category: acc.player_category,
          level: acc.level != null ? Number(acc.level) : null,
        })) {
          throw new Error(
            `${acc.name || name} não é elegível para a categoria ${category.name}`,
          );
        }
      }
    } else if (categoryId) {
      const { data: category } = await supabase
        .from("tournament_categories")
        .select("name, accepted_levels, min_level, max_level")
        .eq("id", categoryId)
        .maybeSingle();
      const hasRestriction =
        (Array.isArray(category?.accepted_levels) && category!.accepted_levels!.length > 0) ||
        category?.min_level != null ||
        category?.max_level != null;
      if (hasRestriction) {
        throw new Error(
          `${name} tem de ter conta Padel1 com nível/categoria para a categoria ${category?.name || ""}`.trim(),
        );
      }
    }
  }
  return {
    tournament_id: tournamentId,
    category_id: categoryId,
    name,
    email: email || null,
    phone_number: phone || null,
    user_id,
    player_account_id,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 200,
      headers: corsHeaders,
    });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const resendApiKey = Deno.env.get("RESEND_API_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    const payload = await req.json();
    
    if (payload.type === "checkout.session.completed") {
      const session = payload.data.object;
      const metadata = session.metadata || {};

      if (metadata.tournamentId && metadata.discountCodeId) {
        await redeemTournamentDiscount(supabase, session);
      }

      // ====== Handle Open Game Payments ======
      if (metadata.type === 'open_game' && metadata.gameId) {
        const { gameId, paymentType, playerAccountId, userId } = metadata;

        // Update payment record
        await supabase
          .from('open_game_payments')
          .update({
            stripe_payment_intent_id: session.payment_intent,
            status: 'succeeded',
            updated_at: new Date().toISOString(),
          })
          .eq('stripe_session_id', session.id);

        // Update player payment_status
        if (playerAccountId) {
          await supabase
            .from('open_game_players')
            .update({
              payment_status: 'paid',
              stripe_session_id: session.id,
            })
            .eq('game_id', gameId)
            .eq('player_account_id', playerAccountId);
        }

        // If full_court payment, mark ALL players as paid
        if (paymentType === 'full_court') {
          await supabase
            .from('open_game_players')
            .update({ payment_status: 'paid' })
            .eq('game_id', gameId);
        }

        console.log(`Open game payment completed: game=${gameId}, type=${paymentType}, player=${playerAccountId}`);

        return new Response(
          JSON.stringify({ success: true, message: 'Open game payment processed' }),
          { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      // Partner confirmation creates the team before payment. Complete that
      // existing registration instead of creating duplicate players/team.
      if (metadata.existingTeamId && metadata.tournamentId) {
        const { data: existingTeam, error: teamLookupError } = await supabase
          .from('teams')
          .select('id, tournament_id, partner_match_invite_id')
          .eq('id', metadata.existingTeamId)
          .eq('tournament_id', metadata.tournamentId)
          .maybeSingle();
        if (teamLookupError || !existingTeam?.partner_match_invite_id) {
          throw new Error('Partner invite team not found');
        }

        const { data: existingPartnerTransaction } = await supabase
          .from('payment_transactions')
          .select('id')
          .eq('stripe_checkout_session_id', session.id)
          .maybeSingle();

        let transactionId = existingPartnerTransaction?.id;
        if (!transactionId) {
          const { data: transaction, error: transactionError } = await supabase
            .from('payment_transactions')
            .insert({
              tournament_id: metadata.tournamentId,
              stripe_checkout_session_id: session.id,
              stripe_payment_intent_id: session.payment_intent,
              amount: session.amount_total / 100,
              currency: session.currency || 'eur',
              status: 'succeeded',
              organizer_user_id: metadata.organizerUserId,
              metadata: {
                teamName: metadata.teamName,
                categoryId: metadata.categoryId || null,
                partnerMatchInviteId: existingTeam.partner_match_invite_id,
              },
            })
            .select('id')
            .single();
          if (transactionError || !transaction) {
            throw new Error(`Failed to create payment transaction: ${transactionError?.message}`);
          }
          transactionId = transaction.id;
        }

        const { error: updateTeamError } = await supabase
          .from('teams')
          .update({
            payment_status: 'paid',
            payment_transaction_id: transactionId,
          })
          .eq('id', existingTeam.id);
        if (updateTeamError) throw updateTeamError;

        return new Response(
          JSON.stringify({ success: true, message: 'Partner registration payment completed' }),
          { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }

      const { data: existingTransaction } = await supabase
        .from('payment_transactions')
        .select('*')
        .eq('stripe_checkout_session_id', session.id)
        .maybeSingle();

      if (existingTransaction) {
        console.log(`Found existing transaction for session ${session.id}`);

        const registrationData = existingTransaction.metadata?.registration_data;
        if (!registrationData || !registrationData.team) {
          console.log('No registration_data found in existing transaction');
          return new Response(JSON.stringify({ received: true }), {
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const teamData = registrationData.team;
        const categoryId = existingTransaction.metadata?.category_id;
        const tid = existingTransaction.tournament_id as string;

        const p1 = await buildTournamentPlayerRow(
          supabase,
          tid,
          categoryId || null,
          teamData.player1.name,
          teamData.player1.email,
          teamData.player1.phone,
        );
        const p2 = await buildTournamentPlayerRow(
          supabase,
          tid,
          categoryId || null,
          teamData.player2.name,
          teamData.player2.email,
          teamData.player2.phone,
        );

        const { data: players, error: playersError } = await supabase
          .from('players')
          .insert([p1, p2])
          .select();

        if (playersError || !players || players.length !== 2) {
          throw new Error(`Failed to create players: ${playersError?.message}`);
        }

        const { data: teamsCount } = await supabase
          .from('teams')
          .select('*', { count: 'exact', head: true })
          .eq('tournament_id', existingTransaction.tournament_id);

        await supabase
          .from('payment_transactions')
          .update({
            stripe_payment_intent_id: session.payment_intent,
            status: 'succeeded',
            updated_at: new Date().toISOString()
          })
          .eq('id', existingTransaction.id);

        const { error: teamError } = await supabase
          .from('teams')
          .insert({
            tournament_id: existingTransaction.tournament_id,
            name: teamData.name,
            player1_id: players[0].id,
            player2_id: players[1].id,
            seed: (teamsCount?.length || 0) + 1,
            category_id: categoryId || null,
            payment_status: 'paid',
            payment_transaction_id: existingTransaction.id
          });

        if (teamError) {
          throw new Error(`Failed to create team: ${teamError.message}`);
        }

        console.log(`Team ${teamData.name} registered successfully from existing transaction`);

        return new Response(
          JSON.stringify({
            success: true,
            message: "Team registered successfully",
            teamName: teamData.name
          }),
          {
            status: 200,
            headers: {
              ...corsHeaders,
              "Content-Type": "application/json",
            },
          }
        );
      }

      if (metadata.tournamentId) {
        const { tournamentId, categoryId, isIndividual, teamName, player1Name, player1Email, player1Phone, player2Name, player2Email, player2Phone, organizerUserId, clubTeamId } = metadata;

        const isIndividualRegistration = isIndividual === "true";

        if (isIndividualRegistration) {
          const indRow = await buildTournamentPlayerRow(
            supabase,
            tournamentId,
            categoryId || null,
            player1Name,
            player1Email,
            player1Phone,
          );
          const { error: playerError } = await supabase
            .from('players')
            .insert(indRow);

          if (playerError) {
            throw new Error(`Failed to create individual player: ${playerError.message}`);
          }

          if (clubTeamId) {
            const { error: teamError } = await supabase.rpc("assign_club_tournament_player_paid", {
              p_tournament_id: tournamentId,
              p_team_id: clubTeamId,
              p_phone: player1Phone || "",
              p_name: player1Name || "",
              p_email: player1Email || "",
            });
            if (teamError) {
              console.error(`Club tournament team assignment failed: ${teamError.message}`);
            }
          }

          console.log(`Individual player ${player1Name} registered successfully with payment`);

          return new Response(
            JSON.stringify({
              success: true,
              message: "Player registered successfully",
              playerName: player1Name
            }),
            {
              status: 200,
              headers: {
                ...corsHeaders,
                "Content-Type": "application/json",
              },
            }
          );
        } else {
          const p1 = await buildTournamentPlayerRow(
            supabase,
            tournamentId,
            categoryId || null,
            player1Name,
            player1Email,
            player1Phone,
          );
          const p2 = await buildTournamentPlayerRow(
            supabase,
            tournamentId,
            categoryId || null,
            player2Name,
            player2Email,
            player2Phone,
          );
          const { data: players, error: playersError } = await supabase
            .from('players')
            .insert([p1, p2])
            .select();

          if (playersError || !players || players.length !== 2) {
            throw new Error(`Failed to create players: ${playersError?.message}`);
          }

          const { data: teamsCount } = await supabase
            .from('teams')
            .select('*', { count: 'exact', head: true })
            .eq('tournament_id', tournamentId);

          const { data: transaction } = await supabase
            .from('payment_transactions')
            .insert({
              tournament_id: tournamentId,
              stripe_checkout_session_id: session.id,
              stripe_payment_intent_id: session.payment_intent,
              amount: session.amount_total / 100,
              currency: session.currency || 'eur',
              status: 'succeeded',
              organizer_user_id: organizerUserId,
              metadata: { teamName, categoryId: categoryId || null }
            })
            .select()
            .single();

          if (!transaction) {
            throw new Error('Failed to create payment transaction');
          }

          const { error: teamError } = await supabase
            .from('teams')
            .insert({
              tournament_id: tournamentId,
              name: teamName,
              player1_id: players[0].id,
              player2_id: players[1].id,
              seed: (teamsCount?.length || 0) + 1,
              category_id: categoryId || null,
              payment_status: 'paid',
              payment_transaction_id: transaction.id
            });

          if (teamError) {
            throw new Error(`Failed to create team: ${teamError.message}`);
          }

          console.log(`Team ${teamName} registered successfully with payment`);

          return new Response(
            JSON.stringify({
              success: true,
              message: "Team registered successfully",
              teamName
            }),
            {
              status: 200,
              headers: {
                ...corsHeaders,
                "Content-Type": "application/json",
              },
            }
          );
        }
      }

      const email = session.customer_details?.email || session.customer_email;

      if (!email) {
        throw new Error("No email found in Stripe session");
      }

      const password = crypto.randomUUID().replace(/-/g, "").substring(0, 16);

      const { data: authData, error: authError } = await supabase.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: {
          source: 'boostpadel_store',
          stripe_session_id: session.id
        }
      });

      if (authError) {
        console.error("Error creating user:", authError);
        throw authError;
      }

      console.log(`User created successfully: ${email}`);

      await supabase
        .from('user_logo_settings')
        .insert({
          user_id: authData.user.id,
          role: 'organizer',
          is_paid_organizer: true,
          logo_url: null
        });

      const emailHtml = `
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="utf-8">
            <style>
              body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
              .container { max-width: 600px; margin: 0 auto; padding: 20px; }
              .header { background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
              .content { background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px; }
              .credentials { background: white; padding: 20px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #667eea; }
              .credential-item { margin: 10px 0; }
              .label { font-weight: bold; color: #667eea; }
              .value { font-family: 'Courier New', monospace; background: #f0f0f0; padding: 8px 12px; border-radius: 4px; display: inline-block; margin-top: 5px; }
              .button { display: inline-block; background: #667eea; color: white; padding: 12px 30px; text-decoration: none; border-radius: 5px; margin: 20px 0; }
              .footer { text-align: center; color: #666; font-size: 12px; margin-top: 30px; }
            </style>
          </head>
          <body>
            <div class="container">
              <div class="header">
                <h1>Bem-vindo ao Torneio de Padel!</h1>
              </div>
              <div class="content">
                <p>Ola!</p>
                <p>Obrigado pela sua compra! A sua conta foi criada com sucesso.</p>
                
                <div class="credentials">
                  <h3>As suas credenciais de acesso:</h3>
                  <div class="credential-item">
                    <div class="label">Email:</div>
                    <div class="value">${email}</div>
                  </div>
                  <div class="credential-item">
                    <div class="label">Password temporaria:</div>
                    <div class="value">${password}</div>
                  </div>
                </div>

                <p><strong>Importante:</strong> Por razoes de seguranca, recomendamos que altere a sua password assim que fizer login pela primeira vez.</p>
                
                <p style="text-align: center;">
                  <a href="${supabaseUrl.replace('.supabase.co', '.netlify.app')}" class="button">Aceder a Plataforma</a>
                </p>

                <p>Se tiver alguma questao, nao hesite em contactar-nos.</p>
                
                <p>Bom torneio!</p>
              </div>
              <div class="footer">
                <p>Este e um email automatico. Por favor nao responda.</p>
              </div>
            </div>
          </body>
        </html>
      `;

      const resendResponse = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${resendApiKey}`,
        },
        body: JSON.stringify({
          from: "Torneio Padel <onboarding@resend.dev>",
          to: [email],
          subject: "Bem-vindo! As suas credenciais de acesso",
          html: emailHtml,
        }),
      });

      if (!resendResponse.ok) {
        const errorData = await resendResponse.text();
        console.error("Resend error:", errorData);
        throw new Error(`Failed to send email: ${errorData}`);
      }

      const emailResult = await resendResponse.json();
      console.log("Email sent successfully:", emailResult);
      
      return new Response(
        JSON.stringify({
          success: true,
          message: "User account created and email sent",
          email,
          emailId: emailResult.id,
        }),
        {
          status: 200,
          headers: {
            ...corsHeaders,
            "Content-Type": "application/json",
          },
        }
      );
    }

    return new Response(
      JSON.stringify({ received: true }),
      {
        status: 200,
        headers: {
          ...corsHeaders,
          "Content-Type": "application/json",
        },
      }
    );
  } catch (error) {
    console.error("Webhook error:", error);
    return new Response(
      JSON.stringify({
        error: error.message,
      }),
      {
        status: 400,
        headers: {
          ...corsHeaders,
          "Content-Type": "application/json",
        },
      }
    );
  }
});