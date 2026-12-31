import { For, batch, createApp, shallowSignal } from 'essor';

const adjectives = ['pretty', 'large', 'big', 'small', 'tall', 'short', 'long', 'handsome', 'plain', 'quaint', 'clean', 'elegant', 'easy', 'angry', 'crazy', 'helpful', 'mushy', 'odd', 'unsightly', 'adorable', 'important', 'inexpensive', 'cheap', 'expensive', 'fancy'];
const colors = ['red', 'yellow', 'blue', 'green', 'pink', 'brown', 'purple', 'brown', 'white', 'black', 'orange'];
const nouns = ['table', 'chair', 'house', 'bbq', 'desk', 'car', 'pony', 'cookie', 'sandwich', 'burger', 'pizza', 'mouse', 'keyboard'];

const random = (max) => Math.round(Math.random() * 1000) % max;
let nextId = 1;

function buildData(count) {
  const rows = Array.from({ length: count });
  for (let i = 0; i < count; i++) {
    rows[i] = {
      id: nextId++,
      label: shallowSignal(
        `${adjectives[random(adjectives.length)]} ${colors[random(colors.length)]} ${nouns[random(nouns.length)]}`,
      ),
    };
  }
  return rows;
}

const data = shallowSignal([]);
const selectedId = shallowSignal(null);

function replaceRows(count) {
  batch(() => {
    selectedId.value = null;
    data.value = buildData(count);
  });
}

function appendRows() {
  data.value = data.value.concat(buildData(1000));
}

function updateRows() {
  batch(() => {
    const rows = data.value;
    for (let i = 0; i < rows.length; i += 10) {
      rows[i].label.value += ' !!!';
    }
  });
}

function swapRows() {
  if (data.value.length <= 998) return;
  const rows = data.value.slice();
  [rows[1], rows[998]] = [rows[998], rows[1]];
  data.value = rows;
}

function removeRow(id) {
  if (selectedId.value === id) selectedId.value = null;
  data.value = data.value.toSpliced(
    data.value.findIndex((row) => row.id === id),
    1,
  );
}

function Button({ id, onClick, children }) {
  return (
    <div class="col-sm-6 smallpad">
      <button type="button" class="btn btn-primary btn-block" id={id} onClick={onClick}>
        {children}
      </button>
    </div>
  );
}

function Main() {
  return (
    <div class="container">
      <div class="jumbotron">
        <div class="row">
          <div class="col-md-6">
            <h1>Essor Benchmark Keyed</h1>
          </div>
          <div class="col-md-6">
            <div class="row">
              <Button id="run" onClick={() => replaceRows(1000)}>Create 1,000 rows</Button>
              <Button id="runlots" onClick={() => replaceRows(10000)}>Create 10,000 rows</Button>
              <Button id="add" onClick={appendRows}>Append 1,000 rows</Button>
              <Button id="update" onClick={updateRows}>Update every 10th row</Button>
              <Button id="clear" onClick={() => replaceRows(0)}>Clear</Button>
              <Button id="swaprows" onClick={swapRows}>Swap Rows</Button>
            </div>
          </div>
        </div>
      </div>
      <table class="table table-hover table-striped test-data">
        <tbody id="tbody">
          <For each={data}>
            {(row) => {
              const rowId = row.id;
              return (
                <tr class={selectedId.value === rowId ? 'danger' : ''}>
                  <td class="col-md-1" textContent={rowId} />
                  <td class="col-md-4">
                    <a onClick={() => (selectedId.value = rowId)} textContent={row.label.value} />
                  </td>
                  <td class="col-md-1">
                    <a onClick={() => removeRow(rowId)}>
                      <span class="glyphicon glyphicon-remove" aria-hidden="true" />
                    </a>
                  </td>
                  <td class="col-md-6" />
                </tr>
              );
            }}
          </For>
        </tbody>
      </table>
      <span class="preloadicon glyphicon glyphicon-remove" aria-hidden="true" />
    </div>
  );
}

createApp(Main, '#main');
