import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.auralis.music',
  appName: 'Auralis',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
  plugins: {
    SocialLogin: {
      providers: {
        google: true,
        facebook: false,
        apple: false,
        twitter: false,
      },
    },
  },
  // NOTE: Intentionally do NOT enable global plugins.CapacitorHttp here.
  // Direct native HTTP calls are made selectively via CapacitorHttp.get/post
  // so <audio> streaming and IndexedDB blobs stay fast and untouched.
};

export default config;
