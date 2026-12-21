import { optionsFor, run } from './lib/runtime.js'

export const options = optionsFor('read')

export default function () {
  run('read')
}
