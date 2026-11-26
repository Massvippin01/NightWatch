import { cookies } from "next/headers";

export const USER_COOKIE_NAME = "nightwatch_user_id";

export function getOrCreateUserId(): string {
  const cookieStore = cookies();
  const existing = cookieStore.get(USER_COOKIE_NAME);
  if (existing?.value) {
    return existing.value;
  }
  return `guest-${crypto.randomUUID().slice(0, 8)}`;
}
