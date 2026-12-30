import type {Metadata} from 'next';
import './globals.css';
import { AppDialogs } from "@/components/ui/app-dialogs"
import { Toaster } from "@/components/ui/toaster"
import { AuthProvider } from '@/hooks/use-auth';
import { OrganisationProvider } from '@/hooks/use-organisation';

export const metadata: Metadata = {
  title: 'CareHub',
  description: 'A comprehensive solution for managing care services.',
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: '16x16 32x32 48x48' },
      { url: '/favicon.png', type: 'image/png', sizes: '192x192' },
    ],
    apple: '/apple-touch-icon.png',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet" />
      </head>
      <body className="font-body antialiased">
        <AuthProvider>
          <OrganisationProvider>
            {children}
          </OrganisationProvider>
        </AuthProvider>
        <AppDialogs />
        <Toaster />
      </body>
    </html>
  );
}
