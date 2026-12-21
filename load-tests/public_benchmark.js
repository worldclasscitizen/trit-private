import { optionsFor, run } from './lib/runtime.js'

export const options = optionsFor('public')

export default function () {
  run('public')
}
