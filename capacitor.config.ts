import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "cn.tonighteats.campus",
  appName: "今晚吃啥",
  webDir: "dist",
  server: { androidScheme: "http", cleartext: true },
  android: {
    backgroundColor: "#FFFAF3",
    allowMixedContent: true,
    adjustMarginsForEdgeToEdge: "auto",
  },
};
export default config;
