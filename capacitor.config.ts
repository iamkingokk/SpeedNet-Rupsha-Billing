import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.speednetrupsha.billing',
  appName: 'SpeedNet Rupsha',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    cleartext: true,
    allowNavigation: [
      'speed-net-rupsha-billing.vercel.app',
      '*.vercel.app',
      'localhost',
      '127.0.0.1',
      '192.168.*',
      '10.*',
      '172.*',
    ],
  },
  android: {
    allowMixedContent: true,
    backgroundColor: '#020617',
  },
};

export default config;
