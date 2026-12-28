// Validate against a fixed origin, never a request-controlled Host.
const origin = 'https://internal.invalid';
const encodedLeadingSeparator = /^\/%(?:25)*(?:2f|5c)/i;
const authPage = /^\/auth\/(?:login|register)\/?$/i;

const hasControl = (value: string): boolean => [...value].some(char => {
    const code = char.charCodeAt(0);
    return code < 32 || (code >= 127 && code <= 159);
});

const isInternal = (url: URL): boolean =>
    url.origin === origin && !url.pathname.startsWith('//') &&
    !encodedLeadingSeparator.test(url.pathname) && !authPage.test(url.pathname.replace(/\/+/g, '/'));

export const safeReturnPath = (value: unknown): string => {
    if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return '/';
    if (value.includes('\\') || hasControl(value)) return '/';

    try {
        const url = new URL(value, origin);
        if (!isInternal(url)) return '/';
        // Inspect a decoded path to reject disguised leading URL separators; never emit the decoded path.
        const decodedPath = decodeURIComponent(url.pathname);
        if (hasControl(decodedPath) || decodedPath.startsWith('//') || decodedPath.startsWith('/\\')) return '/';
        const decoded = new URL(decodedPath, origin);
        return isInternal(decoded) ? value : '/';
    } catch {
        return '/';
    }
};
