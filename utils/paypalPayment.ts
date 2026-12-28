type PaymentResult = { status: number; message: string };
type OrderSnapshot = { total: number; isPaid: boolean; transactionId?: string };
type PaymentDependencies = {
    getUserId(): Promise<unknown>;
    getOrder(orderId: string, userId: string): Promise<OrderSnapshot | null>;
    fetchOrder(transactionId: string): Promise<unknown>;
    markPaid(orderId: string, userId: string, transactionId: string): Promise<boolean>;
};

type RequestOptions = {
    headers: Record<string, string>;
    maxRedirects: number;
    timeout: number;
};

type PaymentHttp = {
    post(url: string, body: URLSearchParams, options: RequestOptions): Promise<{ data: unknown }>;
    get(url: string, options: RequestOptions): Promise<{ data: unknown }>;
};

type PayPalConfig = {
    oauthUrl?: string;
    ordersUrl?: string;
    clientId?: string;
    secret?: string;
};

// PayPal's current REST hosts are api-m; accept the official legacy
// aliases in configuration only, and always call the canonical host.
const PAYPAL_ORIGINS = [
    { canonical: 'https://api-m.paypal.com', aliases: ['https://api-m.paypal.com', 'https://api.paypal.com'] },
    { canonical: 'https://api-m.sandbox.paypal.com', aliases: ['https://api-m.sandbox.paypal.com', 'https://api.sandbox.paypal.com'] },
] as const;
const OAUTH_PATH = '/v1/oauth2/token';
const ORDERS_PATH = '/v2/checkout/orders';

const isObjectId = (value: unknown): value is string =>
    typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value);

// PayPal Orders v2 defines the id as 1–36 uppercase alphanumeric characters.
// Reject whitespace, path delimiters and other values instead of coercing them.
export const isPayPalOrderId = (value: unknown): value is string =>
    typeof value === 'string' && /^[A-Z0-9]{1,36}$/.test(value);

export const trustedPayPalOrigin = (config: PayPalConfig): string => {
    // Match complete endpoints (never parse arbitrary hosts); both must belong
    // to the same environment. The orders collection may end with one slash.
    const environment = PAYPAL_ORIGINS.find(({ aliases }) =>
        aliases.some(value => config.oauthUrl === value + OAUTH_PATH) &&
        aliases.some(value => config.ordersUrl === value + ORDERS_PATH || config.ordersUrl === value + ORDERS_PATH + '/')
    );
    if (!environment) throw new Error('Invalid PayPal endpoint configuration');
    return environment.canonical;
};

export async function fetchPayPalOrder(
    http: PaymentHttp, config: PayPalConfig, transactionId: unknown
): Promise<unknown> {
    if (!isPayPalOrderId(transactionId)) throw new Error('Invalid PayPal order ID');
    const origin = trustedPayPalOrigin(config);
    if (!config.clientId || !config.secret) throw new Error('Missing PayPal configuration');

    const authorization = Buffer.from(config.clientId + ':' + config.secret, 'utf8').toString('base64');
    const { data: oauth } = await http.post(origin + OAUTH_PATH,
        new URLSearchParams('grant_type=client_credentials'), {
            headers: { Authorization: 'Basic ' + authorization, 'Content-Type': 'application/x-www-form-urlencoded' },
            maxRedirects: 0,
            timeout: 10000,
        });
    const auth = oauth as { access_token?: unknown } | null;
    if (typeof auth?.access_token !== 'string' || !auth.access_token) {
        throw new Error('Invalid PayPal authentication response');
    }

    const { data } = await http.get(origin + ORDERS_PATH + '/' + encodeURIComponent(transactionId), {
        headers: { Authorization: 'Bearer ' + auth.access_token },
        maxRedirects: 0,
        timeout: 10000,
    });
    return data;
}

export async function completePayment(
    body: unknown, deps: PaymentDependencies
): Promise<PaymentResult> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return { status: 400, message: 'Solicitud de pago inválida' };
    }
    const { transactionId, orderId } = body as Record<string, unknown>;
    if (!isPayPalOrderId(transactionId) || !isObjectId(orderId)) {
        return { status: 400, message: 'Identificadores de pago inválidos' };
    }

    try {
        const userId = await deps.getUserId();
        if (!isObjectId(userId)) return { status: 401, message: 'Debe iniciar sesión' };

        const order = await deps.getOrder(orderId, userId);
        if (!order) return { status: 404, message: 'Orden no encontrada' };

        if (order.isPaid) {
            return order.transactionId === transactionId
                ? { status: 200, message: 'Orden pagada' }
                : { status: 409, message: 'Orden ya pagada' };
        }

        let remote: unknown;
        try {
            remote = await deps.fetchOrder(transactionId);
        } catch {
            return { status: 502, message: 'No se pudo verificar el pago' };
        }
        const payment = remote as {
            id?: unknown;
            status?: unknown;
            purchase_units?: Array<{ amount?: { value?: unknown } }>;
        } | null;
        if (payment?.id !== transactionId || payment.status !== 'COMPLETED') {
            return { status: 401, message: 'Orden no reconocida' };
        }
        const value = Array.isArray(payment.purchase_units) && payment.purchase_units.length === 1
            ? payment.purchase_units[0]?.amount?.value : undefined;
        if (typeof value !== 'string' || !/^[0-9]+(?:\.[0-9]+)?$/.test(value) ||
            !Number.isFinite(Number(value)) || order.total !== Number(value)) {
            return { status: 400, message: 'Los montos de PayPal y nuestra orden no son iguales' };
        }
        if (!(await deps.markPaid(orderId, userId, transactionId))) {
            return { status: 409, message: 'La orden cambió durante la verificación' };
        }
        return { status: 200, message: 'Orden pagada' };
    } catch {
        return { status: 500, message: 'No se pudo procesar el pago' };
    }
}