// Keep skip status and failures attached to the named test, independent of CLI formatting.
export default async function* mediaReporter(events) {
  for await (const { type, data } of events) {
    if (type !== 'test:pass' && type !== 'test:fail') continue
    const status = data.skip ? 'skip' : data.todo ? 'todo' : type === 'test:pass' ? 'pass' : 'fail'
    yield JSON.stringify({ name: data.name, status, error: data.details.error?.message }) + '\n'
  }
}
