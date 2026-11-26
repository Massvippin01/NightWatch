import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { USER_COOKIE_NAME } from "./lib/identity";

export function middleware(request: NextRequest) {
  const response = NextResponse.next();
  if (!request.cookies.has(USER_COOKIE_NAME)) {
    const userId = `guest-${crypto.randomUUID().slice(0, 8)}`;
    response.cookies.set(USER_COOKIE_NAME, userId, { path: "/", httpOnly: false });
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
