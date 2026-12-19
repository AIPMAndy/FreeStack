import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { assetHeaders } from './scripts/asset-headers.ts'
import site from './site.config.json' with { type: 'json' }

const officialDemo = 'officialDemo' in site && site.officialDemo === true
const testProtection = 'testProtection' in site && site.testProtection === true
const siteSeo = 'seo' in site && site.seo && typeof site.seo === 'object' ? site.seo : {}
const rawTheme = 'theme' in site && site.theme && typeof site.theme === 'object' ? site.theme : {}
const rawDesignSlug =
  'designSlug' in rawTheme && typeof rawTheme.designSlug === 'string' && /^[a-z0-9][a-z0-9.-]{0,63}$/.test(rawTheme.designSlug)
    ? rawTheme.designSlug
    : undefined
const siteTheme = officialDemo
  ? { preset: 'editorial-paper', mode: 'system', previewDock: false }
  : {
      preset: 'preset' in rawTheme && typeof rawTheme.preset === 'string' ? rawTheme.preset : 'vercel',
      ...(rawDesignSlug ? { designSlug: rawDesignSlug } : {}),
      ...('mode' in rawTheme && typeof rawTheme.mode === 'string' ? { mode: rawTheme.mode } : {}),
      ...('previewDock' in rawTheme && rawTheme.previewDock === true ? { previewDock: true } : {}),
    }
// The protected Worker runs before sample assets and disables live media.
if (officialDemo && !testProtection) {
  throw new Error('Official demos require testProtection: true in site.config.json.')
}

export default defineConfig(({ command, isPreview }) => ({
  environments: {
    client: {
      build: {
        manifest: true,
      },
    },
  },
  define: {
    __OFFICIAL_DEMO__: officialDemo,
    __OFFICIAL_LAUNCH_LINK__: officialDemo && 'officialLaunchLink' in site && site.officialLaunchLink === true,
    __TEST_PROTECTION__: testProtection,
    __SITE_SEO__: JSON.stringify(siteSeo),
    __SITE_THEME__: JSON.stringify(siteTheme),
  },
  plugins: [
    tailwindcss(),
    cloudflare({
      viteEnvironment: { name: 'ssr' },
      config(config) {
        const worker = config.worker
        if (command !== 'serve' || isPreview || !worker || !('assets' in worker) || worker.assets?.runWorkerFirst !== true) {
          return config
        }
        // Let Vite serve its development modules. Deployed assets are routed
        // through the Worker when test protection is enabled.
        return {
          ...config,
          worker: { ...worker, assets: { ...worker.assets, runWorkerFirst: ['/sample/*'] } },
        }
      },
    }),
    tanstackStart(),
    react(),
    assetHeaders,
  ],
}))
