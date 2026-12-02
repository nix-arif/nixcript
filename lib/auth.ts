// @/lib/auth.ts
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { admin, organization, customSession } from "better-auth/plugins";
import { db } from "@/db";
import { profile, schema, session } from "@/db/schema";
import { nextCookies } from "better-auth/next-js";
import { getActiveOrganization } from "@/lib/auth/get-active-organization";
import OrganizationInvitationEmail from "@/components/emails/organization-invitation";
import ResetPasswordEmail from "@/components/emails/reset-password";
import { Resend } from "resend";
import { onOrganizationCreated } from "./organization/on-created";
import { nanoid } from "nanoid";
import { testingSubject } from "./testing-mode";
// import { seedOrganizationRoles } from "@/db/seeds/organization-roles";

const resend = new Resend(process.env.RESEND_API_KEY as string);

const isProduction = process.env.NODE_ENV === "production";
const baseUrl = isProduction
  ? process.env.APP_DOMAIN
  : process.env.BETTER_AUTH_URL;

// "Kuala Lumpur, Malaysia" from the geo headers Vercel adds to each request; null off Vercel (local development)
function locationFrom(headers?: Headers | null): string | null {
  if (!headers) return null;
  const city = headers.get("x-vercel-ip-city");
  const code = headers.get("x-vercel-ip-country");
  const decode = (v: string) => { try { return decodeURIComponent(v); } catch { return v; } };
  let country: string | null = null;
  if (code) { try { country = new Intl.DisplayNames(["en"], { type: "region" }).of(code.toUpperCase()) ?? code; } catch { country = code; } }
  return [city ? decode(city) : null, country].filter(Boolean).join(", ") || null;
}

export const auth = betterAuth({
  session: {
    additionalFields: { location: { type: "string", required: false, input: false } },
  },
  databaseHooks: {
    session: {
      create: {
        before: async (session, context) => {
          const organization = await getActiveOrganization(session.userId);
          return {
            data: {
              ...session,
              activeOrganizationId: organization?.id,
              // where the sign-in came from, for the Active sessions card (Vercel adds the place with the request)
              location: locationFrom(context?.request?.headers ?? context?.headers),
            },
          };
        },
      },
    },
    user: {
      create: {
        after: async (user) => {
          await db
            .insert(profile)
            .values({
              id: nanoid(),
              userId: user.id,
              personalEmail: user.email ?? "",
              pdpaConsent: false,
            })
            .onConflictDoNothing();
        },
      },
    },
  },
  trustedOrigins: [
    "https://nixcrip.com",
    "https://www.nixcrip.com",
    // the deployment's own address, e.g. the testing site
    ...(process.env.APP_DOMAIN ? [process.env.APP_DOMAIN.replace(/\/$/, "")] : []),
    ...(isProduction
      ? []
      : ["http://localhost:3000", "http://192.168.*:3000", "http://172.20.10.*:3000"]),
  ],

  database: drizzleAdapter(db, { provider: "pg", schema }),

  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    async sendResetPassword({ user, url }) {
      await resend.emails.send({
        from: `${process.env.EMAIL_SENDER_NAME} <${process.env.EMAIL_SENDER_ADDRESS}>`,
        to: user.email,
        subject: testingSubject("Reset your password"),
        react: ResetPasswordEmail({ email: user.email, resetLink: url }),
      });
    },
  },

  plugins: [
    admin(),
    organization({
      allowUserToCreateOrganization: async (user) => {
        if (user.role === "admin") return true;
        else return false;
      },
      organizationHooks: {
        afterCreateOrganization: async ({ organization, member, user }) => {
          // Run custom logic after organization is created
          // e.g., create default resources, send notifications
          // await seedOrganizationRoles(organization.id);
          await onOrganizationCreated(organization.id, member.userId);
        },
      },

      dynamicAccessControl: {
        enabled: true,
      },
      teams: { enabled: true },

      async sendInvitationEmail(data) {
        const inviteLink = `${baseUrl}/api/accept-invitation/${data.id}`;

        const { data: dataResend, error } = await resend.emails.send({
          from: `${process.env.EMAIL_SENDER_NAME} <${process.env.EMAIL_SENDER_ADDRESS}>`,
          to: data.email,
          subject: testingSubject("You've been invited to join our organization"),
          react: OrganizationInvitationEmail({
            email: data.email,
            invitedByUsername: data.inviter.user.name,
            invitedByEmail: data.inviter.user.email,
            teamName: data.organization.name,
            inviteLink,
          }),
        });
      },
    }),
    nextCookies(),
  ],
});

export type Session = typeof auth.$Infer.Session;
