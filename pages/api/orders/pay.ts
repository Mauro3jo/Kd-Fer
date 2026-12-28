import type { NextApiRequest, NextApiResponse } from 'next';
import axios from 'axios';
import { getSession } from 'next-auth/react';
import { db } from '../../../database';
import { Order } from '../../../models';
import { completePayment, fetchPayPalOrder } from '../../../utils/paypalPayment';

type Data = { message: string };

export default async function handler(req: NextApiRequest, res: NextApiResponse<Data>) {
    if (req.method !== 'POST') {
        return res.status(400).json({ message: 'Bad request' });
    }

    let connected = false;
    try {
        const result = await completePayment(req.body, {
            async getUserId() {
                const session = await getSession({ req }) as { user?: { _id?: unknown } } | null;
                return session?.user?._id;
            },
            async getOrder(orderId, userId) {
                await db.connect();
                connected = true;
                return Order.findOne({ _id: orderId, user: userId }).lean();
            },
            fetchOrder(transactionId) {
                return fetchPayPalOrder(axios, {
                    oauthUrl: process.env.PAYPAL_OAUTH_URL,
                    ordersUrl: process.env.PAYPAL_ORDERS_URL,
                    clientId: process.env.NEXT_PUBLIC_PAYPAL_CLIENT_ID,
                    secret: process.env.PAYPAL_SECRET,
                }, transactionId);
            },
            async markPaid(orderId, userId, transactionId) {
                const result = await Order.updateOne(
                    { _id: orderId, user: userId, isPaid: false },
                    { $set: { transactionId, isPaid: true } },
                );
                return result.modifiedCount === 1;
            },
        });
        return res.status(result.status).json({ message: result.message });
    } finally {
        if (connected) await db.disconnect();
    }
}