import * as L from "../../shared/logger";
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus from 'element-plus'
import 'element-plus/dist/index.css'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import en from 'element-plus/es/locale/lang/en'
import App from './App.vue'
import router from './router'
import i18n, { getLocale } from './i18n'

const elLocales: Record<string, any> = { 'zh-CN': zhCn, en }

const app = createApp(App)
app.use(createPinia())
app.use(router)
app.use(i18n)
app.use(ElementPlus, { locale: elLocales[getLocale()] || zhCn })

app.config.errorHandler = (err, _instance, info) => {
  L.clogError("renderer", '[Vue Error]', info, err)
  router.push({ path: '/error', query: { message: String(err) } })
}

app.mount('#app')
