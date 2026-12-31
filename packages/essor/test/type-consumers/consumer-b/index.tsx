import { hydrate, reactive } from 'essor';
import { renderToStream } from 'essor/server';

const App = () => <output>{reactive({ count: 2 }).count}</output>;

hydrate(App, '#app');
const stream: AsyncIterableIterator<string> = renderToStream(App);
void stream;
