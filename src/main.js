import { createApp } from 'vue';
import ElLoading from 'element-plus/es/components/loading/index';
import 'element-plus/theme-chalk/base.css';
import 'element-plus/es/components/loading/style/css';
import 'element-plus/es/components/message/style/css';
import 'element-plus/es/components/message-box/style/css';
import '@fontsource-variable/dm-sans';
import App from './App.vue';
import './style.css';

const app = createApp(App);
app.use(ElLoading);
app.mount('#app');
