import { NextRequest, NextResponse } from 'next/server';
import { getToken } from 'next-auth/jwt';
import { safeReturnPath } from './utils/returnPath';

export async function middleware(req: NextRequest) {
    const secret = process.env.NEXTAUTH_SECRET;
    const token = secret ? await getToken({ req, secret }).catch(() => null) : null;
    const pathname = req.nextUrl.pathname;
    if (!token) {
        const login = new URL('/auth/login', req.url);
        login.searchParams.set('p', safeReturnPath(pathname));
        return NextResponse.redirect(login);
    }
    if (pathname === '/admin' || pathname.startsWith('/admin/')) {
        const user = token.user;
        if (!user || typeof user !== 'object' || Array.isArray(user) ||
            (user as { role?: unknown }).role !== 'admin') {
            return NextResponse.redirect(new URL('/', req.url));
        }
    }
    return NextResponse.next();
}

// API authorization remains in the handlers, which preserve the JSON 401 contract.
export const config = { matcher: ['/admin/:path*', '/checkout/:path*'] };
