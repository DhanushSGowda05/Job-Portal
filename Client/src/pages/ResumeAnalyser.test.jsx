import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import axios from 'axios'
import { toast } from 'react-toastify'
import { useAuth } from '@clerk/clerk-react'
import { AppContext } from '../context/AppContext.js'
import ResumeAnalyser from './ResumeAnalyser.jsx'

vi.mock('axios', () => ({
  default: { post: vi.fn() },
}))

vi.mock('react-toastify', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
  },
}))

vi.mock('@clerk/clerk-react', () => ({
  useAuth: vi.fn(),
}))

const backendUrl = 'https://api.example.test'
const expectedChecklistLabels = [
  'Standard Section Headings',
  'Contact Information',
  'Keywords & Skills',
  'Quantified Achievements',
  'Action Verbs',
  'Professional Experience',
  'Education Section',
]

const makeAnalysis = () => ({
  documentType: 'resume',
  overallScore: '8/10',
  strengths: ['Clear achievements'],
  improvements: ['Add more detail'],
  keywords: ['React', 'Node.js'],
  summary: 'A focused synthetic resume summary.',
  performanceMetrics: {
    formatting: 8,
    contentQuality: 8,
    atsCompatibility: 8,
    keywordUsage: 7,
    quantifiableAchievements: 7,
  },
  actionItems: ['Quantify project outcomes'],
  proTips: ['Use concise language'],
  presenceChecklist: expectedChecklistLabels.map((label, index) => ({
    label,
    present: index % 2 === 0,
  })),
})

const makeFile = ({
  name = 'synthetic-resume.pdf',
  type = 'application/pdf',
  size = 128,
} = {}) => new File([new Uint8Array(size)], name, { type })

const renderAnalyser = ({
  auth = {},
  url = backendUrl,
} = {}) => {
  const authValue = {
    isLoaded: true,
    isSignedIn: true,
    getToken: vi.fn().mockResolvedValue('synthetic-clerk-token'),
    ...auth,
  }
  useAuth.mockReturnValue(authValue)

  render(
    <AppContext.Provider value={{ backendUrl: url }}>
      <ResumeAnalyser />
    </AppContext.Provider>,
  )

  return authValue
}

const selectFile = (file) => {
  fireEvent.change(screen.getByLabelText('Choose PDF File'), {
    target: { files: [file] },
  })
}

beforeEach(() => {
  axios.post.mockReset()
  toast.error.mockReset()
  toast.success.mockReset()
  toast.warning.mockReset()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('ResumeAnalyser backend integration', () => {
  it('uploads the original PDF with Clerk auth and renders the backend analysis and checklist', async () => {
    const analysis = makeAnalysis()
    const file = makeFile()
    const getToken = vi.fn().mockResolvedValue('synthetic-clerk-token')
    axios.post.mockResolvedValue({
      data: { success: true, data: analysis },
    })
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    renderAnalyser({ auth: { getToken } })
    selectFile(file)

    expect(await screen.findByText('Analysis Complete')).toBeTruthy()
    expect(screen.getByText(file.name)).toBeTruthy()
    expect(screen.getByText(analysis.summary)).toBeTruthy()
    expect(screen.getByText('Clear achievements')).toBeTruthy()
    expect(screen.getByText('Add more detail')).toBeTruthy()
    expect(screen.getByText('Quantify project outcomes')).toBeTruthy()
    expect(screen.getByText('Use concise language')).toBeTruthy()
    expect(screen.getByText('React')).toBeTruthy()
    expect(screen.getAllByText('8/10').length).toBeGreaterThan(0)

    for (const label of expectedChecklistLabels) {
      expect(screen.getByText(label)).toBeTruthy()
    }

    expect(axios.post).toHaveBeenCalledTimes(1)
    const [url, formData, config] = axios.post.mock.calls[0]
    expect(url).toBe(`${backendUrl}/api/users/analyze-resume`)
    expect(formData).toBeInstanceOf(FormData)
    expect(formData.getAll('resume')).toHaveLength(1)
    expect(formData.get('resume')).toBe(file)
    expect(config.headers).toEqual({
      Authorization: 'Bearer synthetic-clerk-token',
    })
    expect(
      Object.keys(config.headers).some((key) => key.toLowerCase() === 'content-type'),
    ).toBe(false)
    expect(getToken).toHaveBeenCalledTimes(1)
    expect(getToken.mock.invocationCallOrder[0]).toBeLessThan(
      axios.post.mock.invocationCallOrder[0],
    )
    expect(logSpy).not.toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('does not request analysis when Clerk is still loading', () => {
    const getToken = vi.fn()
    renderAnalyser({
      auth: {
        isLoaded: false,
        isSignedIn: undefined,
        getToken,
      },
    })

    expect(screen.getByRole('status').textContent).toBe('Checking your sign-in status...')
    const fileInput = screen.getByLabelText('Choose PDF File')
    const uploadLabel = screen.getByText('Choose PDF File')
    expect(fileInput.disabled).toBe(true)
    expect(uploadLabel.className).toContain('opacity-50')
    expect(uploadLabel.className).toContain('cursor-not-allowed')
    selectFile(makeFile())

    expect(axios.post).not.toHaveBeenCalled()
    expect(getToken).not.toHaveBeenCalled()
    expect(screen.queryByText('Analyzing Your Resume')).toBeNull()
  })

  it('keeps the native file input keyboard-focusable with visible label focus', () => {
    renderAnalyser()
    const fileInput = screen.getByLabelText('Choose PDF File')
    const uploadLabel = screen.getByText('Choose PDF File')

    expect(fileInput.className).toContain('sr-only')
    expect(fileInput.className).not.toContain('hidden')
    fileInput.focus()
    expect(document.activeElement).toBe(fileInput)
    expect(uploadLabel.className).toContain('peer-focus-visible:outline')
  })

  it('rejects signed-out uploads with a sign-in message', () => {
    const getToken = vi.fn()
    renderAnalyser({
      auth: {
        isSignedIn: false,
        getToken,
      },
    })

    expect(screen.getByRole('status').textContent).toBe(
      'You are signed out. Sign in to use authenticated resume analysis.',
    )
    selectFile(makeFile())

    expect(toast.error).toHaveBeenCalledWith('Please sign in to analyze your resume.')
    expect(axios.post).not.toHaveBeenCalled()
    expect(getToken).not.toHaveBeenCalled()
    expect(screen.queryByText('Analyzing Your Resume')).toBeNull()
  })

  it('does not request analysis when Clerk returns no token', async () => {
    const getToken = vi.fn().mockResolvedValue(null)
    renderAnalyser({ auth: { getToken } })
    selectFile(makeFile())

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        'Please sign in again to analyze your resume.',
      )
    })
    expect(axios.post).not.toHaveBeenCalled()
    expect(screen.getByText('Upload your Resume')).toBeTruthy()
  })

  it('rejects non-PDF files before entering the loading state or requesting analysis', () => {
    renderAnalyser()
    selectFile(makeFile({ name: 'synthetic.txt', type: 'text/plain' }))

    expect(toast.error).toHaveBeenCalledWith('Please upload a valid PDF file.')
    expect(axios.post).not.toHaveBeenCalled()
    expect(screen.queryByText('Analyzing Your Resume')).toBeNull()
    expect(screen.getByText('Upload your Resume')).toBeTruthy()
  })

  it('rejects an empty PDF and missing file selection before requesting analysis', () => {
    renderAnalyser()
    selectFile(makeFile({ size: 0 }))

    expect(toast.error).toHaveBeenCalledWith(
      'The selected PDF is empty. Please choose a non-empty file.',
    )
    expect(axios.post).not.toHaveBeenCalled()
    expect(screen.queryByText('Analyzing Your Resume')).toBeNull()

    toast.error.mockClear()
    fireEvent.change(screen.getByLabelText('Choose PDF File'), {
      target: { files: [] },
    })

    expect(toast.error).toHaveBeenCalledWith('Please upload a valid PDF file.')
    expect(axios.post).not.toHaveBeenCalled()
  })

  it('rejects files larger than 10 MB before entering the loading state or requesting analysis', () => {
    const oversizedFile = makeFile({ size: 10 * 1024 * 1024 + 1 })
    renderAnalyser()
    selectFile(oversizedFile)

    expect(toast.error).toHaveBeenCalledWith('The uploaded PDF must be 10 MB or smaller.')
    expect(axios.post).not.toHaveBeenCalled()
    expect(screen.queryByText('Analyzing Your Resume')).toBeNull()
    expect(screen.getByText('Upload your Resume')).toBeTruthy()
  })

  it.each([
    [401, 'Authentication required'],
    [413, 'The PDF exceeds the maximum supported file size.'],
    [415, 'The uploaded file must be a PDF.'],
    [422, 'The PDF appears to contain scanned images. OCR is not available.'],
    [500, 'The resume checklist could not be generated.'],
    [503, 'Resume analysis is temporarily rate limited. Please try again later.'],
    [504, 'Resume analysis timed out. Please try again.'],
  ])('shows the safe backend message for HTTP %i', async (status, safeMessage) => {
    axios.post.mockRejectedValue({
      message: 'PRIVATE AXIOS ERROR DETAILS',
      response: {
        status,
        data: { message: safeMessage, private: 'PRIVATE RESPONSE DETAILS' },
      },
    })
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    renderAnalyser()
    selectFile(makeFile())

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(safeMessage)
    })
    expect(screen.queryByText('Analysis Complete')).toBeNull()
    expect(screen.getByText('Upload your Resume')).toBeTruthy()
    expect(errorSpy).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalledWith('PRIVATE AXIOS ERROR DETAILS')
    expect(toast.error).not.toHaveBeenCalledWith('PRIVATE RESPONSE DETAILS')
  })

  it('uses a status-specific safe fallback when the backend error has no message', async () => {
    axios.post.mockRejectedValue({
      message: 'PRIVATE AXIOS ERROR DETAILS',
      response: { status: 504, data: {} },
    })
    renderAnalyser()
    selectFile(makeFile())

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        'Resume analysis timed out. Please try again.',
      )
    })
    expect(toast.error).not.toHaveBeenCalledWith('PRIVATE AXIOS ERROR DETAILS')
  })

  it('does not render a partial result for an invalid success response', async () => {
    axios.post.mockResolvedValue({
      data: {
        success: true,
        data: {
          documentType: 'resume',
          overallScore: '8/10',
          strengths: ['Should not render'],
        },
      },
    })
    renderAnalyser()
    selectFile(makeFile())

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        'Resume analysis returned an invalid response. Please try again.',
      )
    })
    expect(screen.queryByText('Analysis Complete')).toBeNull()
    expect(screen.queryByText('Should not render')).toBeNull()
    expect(screen.getByText('Upload your Resume')).toBeTruthy()
  })

  it('does not render a partial result when the API reports an unsuccessful response', async () => {
    axios.post.mockResolvedValue({
      data: { success: false, message: 'Safe analysis failure message' },
    })
    renderAnalyser()
    selectFile(makeFile())

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Safe analysis failure message')
    })
    expect(screen.queryByText('Analysis Complete')).toBeNull()
    expect(screen.getByText('Upload your Resume')).toBeTruthy()
  })

  it('prevents duplicate submissions while a request is pending', async () => {
    const analysis = makeAnalysis()
    let resolveRequest
    axios.post.mockReturnValue(new Promise((resolve) => {
      resolveRequest = resolve
    }))
    renderAnalyser()
    const fileInput = screen.getByLabelText('Choose PDF File')
    const file = makeFile()
    fireEvent.change(fileInput, { target: { files: [file] } })
    fireEvent.change(fileInput, { target: { files: [file] } })

    await waitFor(() => {
      expect(axios.post).toHaveBeenCalledTimes(1)
    })
    expect(screen.getByText('Analyzing Your Resume')).toBeTruthy()
    expect(
      screen.getByText('Analyzing Your Resume').closest('[role="status"]'),
    ).not.toBeNull()

    await act(async () => {
      resolveRequest({ data: { success: true, data: analysis } })
    })
    expect(await screen.findByText('Analysis Complete')).toBeTruthy()
    expect(axios.post).toHaveBeenCalledTimes(1)
  })
})
