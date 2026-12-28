import type { NextApiRequest, NextApiResponse } from 'next'
import { canAccessAdminApi } from '../../../utils/serverAuth'
import { Types } from 'mongoose';

import { v2 as cloudinary } from 'cloudinary';
cloudinary.config( process.env.CLOUDINARY_URL || '' );

import { db, SHOP_CONSTANTS } from '../../../database';
import { IProduct, ISize, IType } from '../../../interfaces/products';
import { Product } from '../../../models';

type Data = 
| { message: string }
| IProduct[]
| IProduct;

export default async function handler(req: NextApiRequest, res: NextApiResponse<Data>) {
    if (!(await canAccessAdminApi(req))) return res.status(401).json({ message: 'No autorizado' });
    
    switch (req.method) {
        case 'GET':
            return getProducts( req, res );
            
        case 'PUT':
            return updateProduct( req, res );

        case 'POST':
            return createProduct( req, res )
            
        default:
            return res.status(400).json({ message: 'Bad request' });
    }
    
 
}

const getProducts = async(req: NextApiRequest, res: NextApiResponse<Data>) => {
    
    await db.connect();

    const products = await Product.find()
        .sort({ title: 'asc' })
        .lean();

    await db.disconnect();

    // TODO:
    const updatedProducts = products.map( product => {
        product.images = product.images.map( image => {
            return image.includes('http') ? image : `${ process.env.HOST_NAME}products/${ image }`
        });

        return product;
    })


    res.status(200).json( updatedProducts );

}


// Accept ordinary product fields, not MongoDB update operators or server metadata.
const isStringArray = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every(item => typeof item === 'string');

const readProductFields = (body: unknown): Partial<IProduct> | null => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    const data = body as Record<string, unknown>;
    if (Object.keys(data).some(key => key.startsWith('$') || key.includes('.'))) return null;

    const fields: Partial<IProduct> = {};
    for (const key of ['title', 'description', 'slug'] as const) {
        const value = data[key];
        if (value === undefined) continue;
        if (typeof value !== 'string' || !value.length) return null;
        fields[key] = String(value);
    }
    for (const key of ['price', 'inStock'] as const) {
        const value = data[key];
        if (value === undefined) continue;
        if (typeof value !== 'number' || !Number.isFinite(value)) return null;
        fields[key] = Number(value);
    }

    const { images = [], tags, sizes, type, gender } = data;
    if (!isStringArray(images)) return null;
    fields.images = images.map(item => String(item));
    if (tags !== undefined) {
        if (!isStringArray(tags)) return null;
        fields.tags = tags.map(item => String(item));
    }
    if (sizes !== undefined) {
        if (!isStringArray(sizes) || !sizes.every(item => ['XS','S','M','L','XL','XXL','XXXL'].includes(item))) return null;
        fields.sizes = sizes.map(item => String(item) as ISize);
    }
    if (type !== undefined) {
        if (typeof type !== 'string' || !['shirts','pants','hoodies','hats'].includes(type)) return null;
        fields.type = String(type) as IType;
    }
    if (gender !== undefined) {
        if (typeof gender !== 'string' || !SHOP_CONSTANTS.validGenders.includes(gender)) return null;
        fields.gender = String(gender) as IProduct['gender'];
    }
    return fields;
};

const updateProduct = async(req: NextApiRequest, res: NextApiResponse<Data>) => {
    
    const { _id = '' } = req.body ?? {};
    const fields = readProductFields(req.body);
    if (!fields) {
        return res.status(400).json({ message: 'Datos del producto no válidos' });
    }
    const { images = [] } = fields;

    if ( typeof _id !== 'string' || !/^[a-fA-F0-9]{24}$/.test(_id) ) {
        return res.status(400).json({ message: 'El id del producto no es válido' });
    }
    
    if ( images.length < 2 ) {
        return res.status(400).json({ message: 'Es necesario al menos 2 imágenes' });
    }

    // TODO: posiblemente tendremos un localhost:3000/products/asdasd.jpg


    try {
        
        await db.connect();
        const product = await Product.findOne({ _id: { $eq: new Types.ObjectId(_id) } });
        if ( !product ) {
            await db.disconnect();
            return res.status(400).json({ message: 'No existe un producto con ese ID' });
        }

        await product.updateOne({ $set: fields }, { runValidators: true });

        // TODO: eliminar fotos en Cloudinary
        // https://res.cloudinary.com/cursos-udemy/image/upload/v1645914028/nct31gbly4kde6cncc6i.jpg
        product.images.forEach( async(image) => {
            if ( !images.includes(image) ){
                // Borrar de cloudinary
                const [ fileId, extension ] = image.substring( image.lastIndexOf('/') + 1 ).split('.')
                console.log({ image, fileId, extension });
                await cloudinary.uploader.destroy( fileId );
            }
        });

        await db.disconnect();
        

        return res.status(200).json( product );
        
    } catch (error) {
        console.log(error);
        await db.disconnect();
        return res.status(400).json({ message: 'Revisar la consola del servidor' });
    }

}

const createProduct = async(req: NextApiRequest, res: NextApiResponse<Data>) => {
    
    const fields = readProductFields(req.body);
    if (!fields || typeof fields.slug !== 'string' || !fields.slug.length) {
        return res.status(400).json({ message: 'Datos del producto no válidos' });
    }
    const { images = [], slug } = fields;

    if ( images.length < 1 ) {
        return res.status(400).json({ message: 'El producto necesita al menos 1 imágen' });
    }
    
    // TODO: posiblemente tendremos un localhost:3000/products/asdasd.jpg
    
    try {
        await db.connect();
        const productInDB = await Product.findOne({ slug: { $eq: slug } });
        if ( productInDB ) {
            await db.disconnect();
            return res.status(400).json({ message: 'Ya existe un producto con ese slug' });
        }
        
        const product = new Product( fields );
        await product.save();
        await db.disconnect();

        res.status(201).json( product );


    } catch (error) {
        console.log(error);
        await db.disconnect();
        return res.status(400).json({ message: 'Revisar logs del servidor' });
     }

}

