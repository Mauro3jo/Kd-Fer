import type { GetServerSideProps, GetServerSidePropsContext, NextApiRequest } from 'next';
import { getToken } from 'next-auth/jwt';
import type { JWT } from 'next-auth/jwt';

type ServerRequest = NextApiRequest | GetServerSidePropsContext['req'];
type PageRedirect = { redirect: { destination: string; permanent: false } };

async function readSessionToken(req: ServerRequest): Promise<JWT | null> {
    const secret = process.env.NEXTAUTH_SECRET;
    if (!secret) return null;
    try {
        // Verify the same encrypted session token as the existing middleware.
        // Malformed cookies or Authorization headers must fail closed.
        return await getToken({ req, secret });
    } catch {
        return null;
    }
}

function sessionRole(token: JWT | null): string | null {
    const user = token?.user;
    if (!user || typeof user !== 'object' || Array.isArray(user)) return null;
    const role = (user as { role?: unknown }).role;
    return typeof role === 'string' ? role : null;
}

export async function canAccessAdminApi(req: NextApiRequest): Promise<boolean> {
    const role = sessionRole(await readSessionToken(req));
    return role !== null && ['admin', 'super-user', 'SEO'].includes(role);
}

function loginRedirect(returnPath: string): PageRedirect {
    return {
        redirect: {
            destination: '/auth/login?p=' + encodeURIComponent(returnPath),
            permanent: false,
        },
    };
}

export function adminDetailPath(collection: '/admin/orders' | '/admin/products', value: unknown): string {
    if (typeof value !== 'string' || !value || value === '.' || value === '..') return collection;
    try {
        return collection + '/' + encodeURIComponent(value);
    } catch {
        return collection;
    }
}

export async function adminPageRedirect(req: ServerRequest, returnPath: string): Promise<PageRedirect | null> {
    const token = await readSessionToken(req);
    if (!token) return loginRedirect(returnPath);
    if (sessionRole(token) !== 'admin') {
        return { redirect: { destination: '/', permanent: false } };
    }
    return null;
}

export function adminPageProps(returnPath: string): GetServerSideProps {
    return async ({ req }) => (await adminPageRedirect(req, returnPath)) ?? { props: {} };
}

export function checkoutPageProps(returnPath: string): GetServerSideProps {
    return async ({ req }) => (await readSessionToken(req)) ? { props: {} } : loginRedirect(returnPath);
}
