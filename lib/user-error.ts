// An error whose message is written for the person using the app. Server actions return it to
// the screen; anything else (database, network, a bug) is logged and shown as a general message,
// so internal details never reach a toast.
export class UserError extends Error {}

export function userMessage(e: unknown): string {
  if (e instanceof UserError) return e.message;
  console.error(e);
  return "Something went wrong on our side. Please try again, and tell your administrator if it keeps happening.";
}
