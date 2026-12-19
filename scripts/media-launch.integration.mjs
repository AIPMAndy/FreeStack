import test from 'node:test'
import { checkMedia, project, template, testStandaloneVideo } from './fixtures/media-launch.mjs'

testStandaloneVideo(checkMedia)

test('the Launch preset renders the full film and asset bundle', async t => {
  checkMedia(await project(t, '--preset', 'launch-assistant'), 'pass')
})

test('the source template renders the full film and asset bundle without installed markers', () => {
  checkMedia(template, 'pass')
})
