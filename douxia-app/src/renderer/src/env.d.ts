/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  // Canonical vite/vue SFC shim — `{}` generic args are required by the shim shape.
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  const component: DefineComponent<{}, {}, any>
  export default component
}

interface Window {
  api: typeof import('../../preload/index')['default'] extends never
    ? any
    : any
}
