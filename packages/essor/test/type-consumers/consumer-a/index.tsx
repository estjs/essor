import { createApp, signal } from 'essor';
import { renderToString } from 'essor/server';

const App = () => <button>{signal(1).value}</button>;

createApp(App, document.createElement('div'));
const html: string = renderToString(App);
void html;
