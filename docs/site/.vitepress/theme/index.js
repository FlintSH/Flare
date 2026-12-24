import DefaultTheme from 'vitepress/theme'

import Layout from './Layout.vue'

import Home from './components/Home.vue'
import Screenshot from './components/Screenshot.vue'
import VersionHistory from './components/VersionHistory.vue'
import './style.css'

export default {
  extends: DefaultTheme,
  Layout,
  enhanceApp({ app }) {
    for (const [name, component] of Object.entries({
      Home,
      Screenshot,
      VersionHistory,
    })) {
      app.component(name, component)
    }
  },
}
