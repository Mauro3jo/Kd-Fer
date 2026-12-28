import '../styles/globals.css';
import type { ComponentProps, FC, PropsWithChildren } from 'react';
import type { AppProps } from 'next/app';
import { SessionProvider } from 'next-auth/react'
import { PayPalScriptProvider } from '@paypal/react-paypal-js';


import { CssBaseline, ThemeProvider } from '@mui/material';
import { SWRConfig } from 'swr';

import { lightTheme } from '../themes';
import { AuthProvider, CartProvider, UiProvider } from '../context';

// SWR 1.x supports React 18; its declaration predates explicit FC children.
const ShopSWRConfig: FC<PropsWithChildren<ComponentProps<typeof SWRConfig>>> = SWRConfig;

function MyApp({ Component, pageProps }: AppProps) {
  return (
    <SessionProvider>
      <PayPalScriptProvider options={{ 'client-id': process.env.NEXT_PUBLIC_PAYPAL_CLIENT_ID || '' }}>

        <ShopSWRConfig
          value={{
            fetcher: (resource, init) => fetch(resource, init).then(res => res.json())
          }}
        >
          <AuthProvider>
            <CartProvider>
              <UiProvider>
                <ThemeProvider theme={ lightTheme}>
                    <CssBaseline />
                    <Component {...pageProps} />
                </ThemeProvider>
              </UiProvider>
            </CartProvider>
          </AuthProvider>
        </ShopSWRConfig>
       
      </PayPalScriptProvider>
    </SessionProvider>
  )
}

export default MyApp
