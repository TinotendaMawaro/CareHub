import type {Metadata} from 'next';
import './globals.css';
import { Toaster } from "@/components/ui/toaster"
import { AskHost } from "@/components/ui/ask";
import { AuthProvider } from '@/hooks/use-auth';
import { OrganisationProvider } from '@/hooks/use-organisation';

export const metadata: Metadata = {
  title: 'CareHub',
  description: 'A comprehensive solution for managing care services.',
  icons: {
    icon: '/favicon.svg',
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
        <Toaster />
        <AskHost />
      </body>
    </html>
  );
}
