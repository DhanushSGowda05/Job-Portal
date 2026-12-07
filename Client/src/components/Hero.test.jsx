import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AppContext } from '../context/AppContext.js'
import Hero from './Hero'

afterEach(() => cleanup())

describe('Hero job search', () => {
  it('submits the entered title and location and marks the search active', async () => {
    const setsearchFilter = vi.fn()
    const setisSearched = vi.fn()
    const user = userEvent.setup()

    render(
      <AppContext.Provider value={{ setsearchFilter, setisSearched }}>
        <Hero />
      </AppContext.Provider>,
    )

    await user.type(screen.getByPlaceholderText('Search for Jobs'), 'Frontend Engineer')
    await user.type(screen.getByPlaceholderText('location'), 'Bengaluru')
    await user.click(screen.getByRole('button', { name: 'Search' }))

    expect(setsearchFilter).toHaveBeenCalledWith({
      title: 'Frontend Engineer',
      location: 'Bengaluru',
    })
    expect(setisSearched).toHaveBeenCalledWith(true)
  })
})
