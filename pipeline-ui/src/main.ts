import './app.css'
import '../../internal/server/web/assets/workbench-shell.css'
import '../../internal/server/web/assets/workbench-shell.js'
import App from './App.svelte'
import { mount } from 'svelte'

const app = mount(App, {
  target: document.getElementById('app')!,
})

export default app
