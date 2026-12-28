import jwt from 'jsonwebtoken';
import { createSecretKey } from 'node:crypto';

const secretKey = () => {
    const seed = process.env.JWT_SECRET_SEED;
    if (!seed) {
        throw new Error('No hay semilla de JWT - Revisar variables de entorno');
    }
    return createSecretKey(Buffer.from(seed, 'utf8'));
};

export const signToken = (_id: string, email: string) => {
    return jwt.sign({ _id, email }, secretKey(), { algorithm: 'HS256', expiresIn: '30d' });
};

export const isValidToken = (token: string): Promise<string> => {
    const key = secretKey();
    if (typeof token !== 'string' || token.length <= 10) {
        return Promise.reject('JWT no es válido');
    }

    try {
        const payload = jwt.verify(token, key, { algorithms: ['HS256'] });
        if (typeof payload !== 'object' || payload === null
            || typeof payload._id !== 'string' || !/^[a-fA-F0-9]{24}$/.test(payload._id)
            || typeof payload.email !== 'string'
            || typeof payload.iat !== 'number' || !Number.isFinite(payload.iat)
            || typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
            return Promise.reject('JWT no es válido');
        }

        return Promise.resolve(payload._id);
    } catch {
        return Promise.reject('JWT no es válido');
    }
};

