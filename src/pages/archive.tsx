import { useEffect, useMemo, useState } from 'react'
import Fuse from 'fuse.js'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import { useArchiveRole } from '../hooks/useArchiveRole'
import NewArchiveRecord from '../components/NewArchiveRecord'
import { exportArchive, type ArchiveExportFormat } from '../lib/archiveExport'
import './Archive.css'


type ArchiveRecord = {
  archive_id: string
  hdd_alpha: string
  hdd_beta: string
  project: string
  year: number
  division: string
  category: string
  sub_category_1: string | null
  sub_category_2: string | null
  sub_category_3: string | null
  lead_crew: string | null
  asst_1: string | null
  asst_2: string | null
  asst_3: string | null
  city: string | null
  state: string | null
  client_id: string
  clients: {
    client_name: string
  } | null
}

const tableColumns: { label: string; value: (record: ArchiveRecord) => string | number }[] = [
  { label: 'Client', value: (record) => record.clients?.client_name ?? '' },
  { label: 'Project', value: (record) => record.project },
  { label: 'Year', value: (record) => record.year ?? '' },
  { label: 'Division', value: (record) => record.division },
  { label: 'Category', value: (record) => record.category },
  {
    label: 'Sub-category',
    value: (record) => [record.sub_category_1, record.sub_category_2, record.sub_category_3]
      .filter(Boolean).join(' · '),
  },
  { label: 'City', value: (record) => record.city ?? '' },
  { label: 'State', value: (record) => record.state ?? '' },
  { label: 'HDD Alpha', value: (record) => record.hdd_alpha },
  { label: 'HDD Beta', value: (record) => record.hdd_beta },
]

const archiveSearchKeys = [
  { name: 'clients.client_name', weight: 2 },
  { name: 'project', weight: 2 },
  { name: 'category', weight: 1.5 },
  { name: 'sub_category_1', weight: 1.2 },
  { name: 'sub_category_2', weight: 1.2 },
  { name: 'sub_category_3', weight: 1.2 },
  { name: 'lead_crew', weight: 1 },
  { name: 'asst_1', weight: 0.8 },
  { name: 'asst_2', weight: 0.8 },
  { name: 'asst_3', weight: 0.8 },
  { name: 'city', weight: 1 },
  { name: 'state', weight: 1 },
  { name: 'hdd_alpha', weight: 0.8 },
  { name: 'hdd_beta', weight: 0.8 },
  { name: 'division', weight: 1 },
  { name: 'year', weight: 0.5 },
] satisfies { name: keyof ArchiveRecord | 'clients.client_name'; weight: number }[]

type Client = { client_id: string; client_name: string }

const PAGE_SIZE = 50
const SHARED_DIVISION = 'phx-and-sfx'
const SHARED_DIVISION_LABEL = 'PHX + SFX (shared projects)'

type ArchiveFilter = {
  key: string
  label: string
  all: string
  values: (record: ArchiveRecord) => (string | null)[]
  normalize?: (value: string) => string
  compare?: (first: string, second: string) => number
}

const normalizeCrew = (value: string) => value.trim().toLowerCase()

const archiveFilters: ArchiveFilter[] = [
  {
    key: 'division', label: 'Division', all: 'All divisions',
    values: (record) => [record.division],
  },
  {
    key: 'category', label: 'Category', all: 'All categories',
    values: (record) => [record.category],
  },
  {
    key: 'subCategory', label: 'Sub-category', all: 'All sub-categories',
    values: (record) => [record.sub_category_1, record.sub_category_2, record.sub_category_3],
  },
  {
    key: 'state', label: 'State', all: 'All states',
    values: (record) => [record.state],
  },
  {
    key: 'city', label: 'City', all: 'All cities',
    values: (record) => [record.city],
  },
  {
    key: 'year', label: 'Year', all: 'All years',
    values: (record) => [record.year == null ? null : String(record.year)],
    compare: (first, second) => Number(second) - Number(first),
  },
  {
    key: 'mainCrew', label: 'Main Crew', all: 'All main crew',
    values: (record) => [record.lead_crew],
    normalize: normalizeCrew,
  },
  {
    key: 'assistantCrew', label: 'Assistant Crew', all: 'All assistant crew',
    values: (record) => [record.asst_1, record.asst_2, record.asst_3],
    normalize: normalizeCrew,
  },
  {
    key: 'hddAlpha', label: 'HDD Alpha', all: 'All HDD Alpha',
    values: (record) => [record.hdd_alpha],
  },
  {
    key: 'hddBeta', label: 'HDD Beta', all: 'All HDD Beta',
    values: (record) => [record.hdd_beta],
  },
]

const divisionFilterIndex = archiveFilters.findIndex(({ key }) => key === 'division')

function getSharedDivisionRecordIds(records: ArchiveRecord[]) {
  const projects = new Map<string, { phx: string[]; sfx: string[] }>()

  for (const record of records) {
    if (record.division !== 'PHX' && record.division !== 'SFX') continue

    const key = JSON.stringify([
      record.client_id, record.project, record.year, record.city, record.state,
    ])
    const project = projects.get(key) ?? { phx: [], sfx: [] }
    projects.set(key, project)
    const divisionRecords = record.division === 'PHX' ? project.phx : project.sfx
    divisionRecords.push(record.archive_id)
  }

  const sharedRecordIds = new Set<string>()
  for (const { phx, sfx } of projects.values()) {
    if (phx.length && sfx.length) {
      phx.forEach((id) => sharedRecordIds.add(id))
      sfx.forEach((id) => sharedRecordIds.add(id))
    }
  }
  return sharedRecordIds
}

function getFilterResults(
  records: ArchiveRecord[],
  filters: Record<string, string>,
  sharedRecordIds: ReadonlySet<string>,
) {
  const filteredRecords: ArchiveRecord[] = []
  const options = archiveFilters.map(() => new Set<string>())
  const selections = archiveFilters.map(({ key, normalize }) => {
    const value = filters[key] ?? ''
    return normalize ? normalize(value) : value
  })

  for (const record of records) {
    const values = archiveFilters.map((filter) =>
      filter.values(record).filter((value): value is string => Boolean(value?.trim())),
    )
    // Shared membership uses the full archive, even when search hides one division.
    if (sharedRecordIds.has(record.archive_id)) {
      values[divisionFilterIndex].push(SHARED_DIVISION)
    }

    const mismatches = archiveFilters.filter(({ normalize }, index) => {
      const selected = selections[index]
      return selected && !values[index].some((value) =>
        (normalize ? normalize(value) : value) === selected,
      )
    })

    if (mismatches.length === 0) {
      filteredRecords.push(record)
    }

    // A dropdown ignores its own selection so it can still offer valid alternatives.
    archiveFilters.forEach((filter, index) => {
      if (mismatches.length === 0 || (mismatches.length === 1 && mismatches[0] === filter)) {
        values[index].forEach((value) => options[index].add(value))
      }
    })
  }

  return {
    filteredRecords,
    filterOptions: options.map((values, index) => [...values].sort(archiveFilters[index].compare)),
  }
}

function Archive() {
  const { session } = useAuth()
  const { role, loading: roleLoading, isAdmin } =
    useArchiveRole()

  const [records, setRecords] = useState<ArchiveRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [exportFormat, setExportFormat] = useState<ArchiveExportFormat>('csv')
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')

  const [search, setSearch] = useState('')
  const [exactSearch, setExactSearch] = useState(false)

  const [filters, setFilters] = useState<Record<string, string>>({})
  const [page, setPage] = useState(1)

  const [selectedRecord, setSelectedRecord] =
    useState<ArchiveRecord | null>(null)

  const [editingRecord, setEditingRecord] =
    useState<ArchiveRecord | null>(null)

  const [editClientAction, setEditClientAction] = useState<'existing' | 'create' | 'rename'>('existing')
  const [editClientSearch, setEditClientSearch] = useState('')
  const [editClients, setEditClients] = useState<Client[]>([])
  const [loadingEditClients, setLoadingEditClients] = useState(false)
  const [editClientError, setEditClientError] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)

  const [archivingRecord, setArchivingRecord] =
    useState<ArchiveRecord | null>(null)

  const [archiving, setArchiving] = useState(false)

  const [showNewRecord, setShowNewRecord] =
    useState(false)

  /*
   * --------------------------------------------------------------------------
   * Load archive records
   * --------------------------------------------------------------------------
   */

  async function loadRecords() {
    setLoading(true)
    setError('')

    const BATCH_SIZE = 1000
    let from = 0
    const allData: any[] = []

    try {
      while (true) {
        const { data, error } = await supabase
          .from('archive_records')
          .select(`
            archive_id,
            client_id,
            hdd_alpha,
            hdd_beta,
            project,
            year,
            division,
            category,
            sub_category_1,
            sub_category_2,
            sub_category_3,
            lead_crew,
            asst_1,
            asst_2,
            asst_3,
            city,
            state,
            clients (
              client_name
            )
          `)
          .order('year', { ascending: false })
          .order('project', { ascending: true })
          .order('archive_id', { ascending: true })
          .range(from, from + BATCH_SIZE - 1)

        if (error) {
          throw error
        }

        if (!data || data.length === 0) {
          break
        }

        allData.push(...data)

        if (data.length < BATCH_SIZE) {
          break
        }

        from += BATCH_SIZE
      }

      const normalizedRecords: ArchiveRecord[] =
        allData.map((record) => ({
          archive_id: record.archive_id,
          hdd_alpha: record.hdd_alpha ?? '',
          hdd_beta: record.hdd_beta ?? '',
          project: record.project ?? '',
          year: record.year,
          division: record.division ?? '',
          category: record.category ?? '',
          sub_category_1:
            record.sub_category_1 ?? null,
          sub_category_2:
            record.sub_category_2 ?? null,
          sub_category_3:
            record.sub_category_3 ?? null,
          lead_crew: record.lead_crew ?? null,
          asst_1: record.asst_1 ?? null,
          asst_2: record.asst_2 ?? null,
          asst_3: record.asst_3 ?? null,
          city: record.city ?? null,
          state: record.state ?? null,
          client_id: record.client_id,
          clients: record.clients
            ? {
                client_name:
                  record.clients.client_name ?? '',
              }
            : null,
        }))

      setRecords(normalizedRecords)
      setPage(1)
    } catch (error) {
      console.error(
        'Error loading archive records:',
        error,
      )

      setError(
        error instanceof Error
          ? error.message
          : 'Failed to load archive records.',
      )
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (session) {
      loadRecords()
    }
  }, [session])

  /*
   * --------------------------------------------------------------------------
   * Search
   * --------------------------------------------------------------------------
   */

  const fuse = useMemo(() => {
    return new Fuse(records, {
      keys: archiveSearchKeys,
      threshold: 0.25,
      ignoreLocation: true,
      minMatchCharLength: 2,
    })
  }, [records])

  const searchedRecords = useMemo(() => {
    const query = search.trim()
    if (!query) return records

    if (exactSearch) {
      const literal = query.toLowerCase()
      return records.filter((record) =>
        archiveSearchKeys.some(({ name }) => {
          const value = name === 'clients.client_name' ? record.clients?.client_name : record[name]
          return (typeof value === 'string' || typeof value === 'number')
            && String(value).toLowerCase().includes(literal)
        }),
      )
    }

    return fuse.search(query).map((result) => result.item)
  }, [records, search, exactSearch, fuse])

  /*
   * --------------------------------------------------------------------------
   * Filters
   * --------------------------------------------------------------------------
   */

  const sharedRecordIds = useMemo(() => getSharedDivisionRecordIds(records), [records])

  const { filteredRecords, filterOptions } = useMemo(
    () => getFilterResults(searchedRecords, filters, sharedRecordIds),
    [searchedRecords, filters, sharedRecordIds],
  )

  // Keep record forms populated from the full archive.
  const divisions = useMemo(() => {
    return Array.from(
      new Set(
        records.map((record) => record.division),
      ),
    ).sort()
  }, [records])

  const categories = useMemo(() => {
    return Array.from(
      new Set(
        records.map((record) => record.category),
      ),
    ).sort()
  }, [records])

  const subCategory1Options = useMemo(() => {
    return Array.from(
      new Set(
        records
          .map(
            (record) =>
              record.sub_category_1,
          )
          .filter(
            (value): value is string =>
              Boolean(value),
          ),
      ),
    ).sort()
  }, [records])

  const subCategory2Options = useMemo(() => {
    return Array.from(
      new Set(
        records
          .map(
            (record) =>
              record.sub_category_2,
          )
          .filter(
            (value): value is string =>
              Boolean(value),
          ),
      ),
    ).sort()
  }, [records])

  const subCategory3Options = useMemo(() => {
    return Array.from(
      new Set(
        records
          .map(
            (record) =>
              record.sub_category_3,
          )
          .filter(
            (value): value is string =>
              Boolean(value),
          ),
      ),
    ).sort()
  }, [records])

  const mainCrewOptions = useMemo(() => {
    return Array.from(
      new Set(
        records
          .map(
            (record) =>
              record.lead_crew,
          )
          .filter(
            (value): value is string =>
              Boolean(value),
          ),
      ),
    ).sort()
  }, [records])

  const assistantCrewOptions = useMemo(() => {
    return Array.from(
      new Set(
        records
          .flatMap((record) => [
            record.asst_1,
            record.asst_2,
            record.asst_3,
          ])
          .filter(
            (value): value is string =>
              Boolean(value),
          ),
      ),
    ).sort()
  }, [records])

  // Combined crew list used by NewArchiveRecord
  const crewOptions = useMemo(() => {
    return Array.from(
      new Set([
        ...mainCrewOptions,
        ...assistantCrewOptions,
      ]),
    ).sort()
  }, [
    mainCrewOptions,
    assistantCrewOptions,
  ])

  const cities = useMemo(() => {
    return Array.from(
      new Set(
        records
          .map((record) => record.city)
          .filter(
            (city): city is string =>
              Boolean(city),
          ),
      ),
    ).sort()
  }, [records])

  const states = useMemo(() => {
    return Array.from(
      new Set(
        records
          .map((record) => record.state)
          .filter(
            (state): state is string =>
              Boolean(state),
          ),
      ),
    ).sort()
  }, [records])

  const hddAlphas = useMemo(() => {
    return Array.from(
      new Set(
        records
          .map(
            (record) =>
              record.hdd_alpha,
          )
          .filter(Boolean),
      ),
    ).sort()
  }, [records])

  const hddBetas = useMemo(() => {
    return Array.from(
      new Set(
        records
          .map(
            (record) =>
              record.hdd_beta,
          )
          .filter(Boolean),
      ),
    ).sort()
  }, [records])

  /*
   * --------------------------------------------------------------------------
   * Pagination
   * --------------------------------------------------------------------------
   */

  const totalPages = Math.max(
    1,
    Math.ceil(
      filteredRecords.length / PAGE_SIZE,
    ),
  )

  const paginatedRecords = useMemo(() => {
    const from =
      (page - 1) * PAGE_SIZE
    const to = from + PAGE_SIZE

    return filteredRecords.slice(from, to)
  }, [filteredRecords, page])

  useEffect(() => {
    if (page > totalPages) {
      setPage(totalPages)
    }
  }, [page, totalPages])

  /*
   * --------------------------------------------------------------------------
   * Clear filters
   * --------------------------------------------------------------------------
   */

  async function handleExport() {
    if (exporting || filteredRecords.length === 0) return

    setExporting(true)
    setExportError('')
    try {
      // Order the active facets by subject, category, production, place, and time.
      const facetOrder = [
        'category', 'subCategory', 'division', 'mainCrew', 'assistantCrew',
        'hddAlpha', 'hddBeta', 'city', 'state', 'year',
      ]
      const facets = facetOrder.flatMap((key) => {
        const value = filters[key]
        if (!value) return []
        if (value === SHARED_DIVISION && key === 'division') return [SHARED_DIVISION_LABEL]
        const label = archiveFilters.find((filter) => filter.key === key)?.label
        return [label + ' ' + value]
      })
      if (search.trim()) facets.unshift((exactSearch ? 'Exact search “' : 'Search “') + search.trim() + '”')

      await exportArchive(
        exportFormat,
        tableColumns.map((column) => column.label),
        filteredRecords.map((record) => tableColumns.map((column) => column.value(record))),
        'PHX Archive — ' + (facets.length ? facets.join(' · ') : 'All projects'),
      )
    } catch (error) {
      console.error('Archive export failed:', error)
      setExportError('Could not download the archive. Try again.')
    } finally {
      setExporting(false)
    }
  }

  function clearFilters() {
    setSearch('')
    setFilters({})
    setPage(1)
  }

  /*
   * --------------------------------------------------------------------------
   * Update record
   * --------------------------------------------------------------------------
   */

  async function openRecordEditor(record: ArchiveRecord) {
    setEditClientAction('existing')
    setEditClientSearch('')
    setEditClients([])
    setEditClientError('')
    setLoadingEditClients(true)
    setEditingRecord(record)

    try {
      const { data, error } = await supabase
        .from('clients')
        .select('client_id, client_name')
        .order('client_name')
        .order('client_id')

      if (error) throw error
      setEditClients(data ?? [])
    } catch {
      setEditClientError('Could not load other clients. Reopen the editor to retry.')
    } finally {
      setLoadingEditClients(false)
    }
  }

  async function handleUpdateRecord(
    event: React.FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault()

    if (!editingRecord || loadingEditClients || savingEdit) {
      return
    }

    const formData = new FormData(
      event.currentTarget,
    )

    const clientId = String(formData.get('client_id') ?? editingRecord.client_id)
    const client = editClients.find((entry) => entry.client_id === clientId)
    if (editClientAction === 'existing' && !client && clientId !== editingRecord.client_id) {
      setEditClientError('Select a client from the list.')
      return
    }

    const clientName = String(formData.get('client_name') ?? '').trim()
    if (editClientAction !== 'existing' && !clientName) return

    const updatedValues = {
      client_id: clientId,
      clients: client ? { client_name: client.client_name } : editingRecord.clients,
      hdd_alpha: String(
        formData.get('hdd_alpha') ?? '',
      ),
      hdd_beta: String(
        formData.get('hdd_beta') ?? '',
      ),
      project: String(
        formData.get('project') ?? '',
      ),
      year: Number(
        formData.get('year'),
      ),
      division: String(
        formData.get('division') ?? '',
      ),
      category: String(
        formData.get('category') ?? '',
      ),
      sub_category_1:
        formData.get('sub_category_1')
          ? String(
              formData.get(
                'sub_category_1',
              ),
            )
          : null,
      sub_category_2:
        formData.get('sub_category_2')
          ? String(
              formData.get(
                'sub_category_2',
              ),
            )
          : null,
      sub_category_3:
        formData.get('sub_category_3')
          ? String(
              formData.get(
                'sub_category_3',
              ),
            )
          : null,
      lead_crew:
        formData.get('lead_crew')
          ? String(
              formData.get('lead_crew'),
            )
          : null,
      asst_1:
        formData.get('asst_1')
          ? String(
              formData.get('asst_1'),
            )
          : null,
      asst_2:
        formData.get('asst_2')
          ? String(
              formData.get('asst_2'),
            )
          : null,
      asst_3:
        formData.get('asst_3')
          ? String(
              formData.get('asst_3'),
            )
          : null,
      city:
        formData.get('city')
          ? String(
              formData.get('city'),
            )
          : null,
      state:
        formData.get('state')
          ? String(
              formData.get('state'),
            )
          : null,
    }

    setSavingEdit(true)
    try {
      const { error, data } = editClientAction === 'existing'
        ? await supabase.rpc('update_archive_record', {
          p_archive_id:
            editingRecord.archive_id,
          p_client_id: clientId,
          p_hdd_alpha:
            updatedValues.hdd_alpha,
          p_hdd_beta:
            updatedValues.hdd_beta,
          p_project:
            updatedValues.project,
          p_year:
            updatedValues.year,
          p_division:
            updatedValues.division,
          p_category:
            updatedValues.category,
          p_sub_category_1:
            updatedValues.sub_category_1,
          p_sub_category_2:
            updatedValues.sub_category_2,
          p_sub_category_3:
            updatedValues.sub_category_3,
          p_lead_crew:
            updatedValues.lead_crew,
          p_asst_1:
            updatedValues.asst_1,
          p_asst_2:
            updatedValues.asst_2,
          p_asst_3:
            updatedValues.asst_3,
          p_city:
            updatedValues.city,
          p_state:
            updatedValues.state,
        })
        : await supabase.rpc('update_archive_record_client', {
          p_record: {
            ...updatedValues,
            archive_id: editingRecord.archive_id,
            client_id: editingRecord.client_id,
          },
          p_action: editClientAction,
          p_client_name: clientName,
        })

      if (error) throw error
      if (editClientAction !== 'existing') {
        const savedClient: Client = data
        updatedValues.client_id = savedClient.client_id
        updatedValues.clients = { client_name: savedClient.client_name }
      }

      setRecords(
        (currentRecords) =>
          currentRecords.map(
            (record) =>
              record.archive_id ===
              editingRecord.archive_id
                ? {
                    ...record,
                    ...updatedValues,
                  }
                : editClientAction === 'rename' && record.client_id === updatedValues.client_id
                  ? { ...record, clients: updatedValues.clients }
                  : record,
          ),
      )

      setSelectedRecord(
        (current) =>
          current &&
          current.archive_id ===
            editingRecord.archive_id
            ? {
                ...current,
                ...updatedValues,
              }
            : current,
      )

      setEditingRecord(null)
    } catch (error) {
      console.error('Update failed:', error)
      alert(error && typeof error === 'object' && 'message' in error
        ? String(error.message)
        : 'Could not save record.')
    } finally {
      setSavingEdit(false)
    }
  }

  /*
   * --------------------------------------------------------------------------
   * Archive record
   * --------------------------------------------------------------------------
   */

  async function handleArchiveRecord() {
    if (!archivingRecord) {
      return
    }

    setArchiving(true)

    const { error } =
      await supabase.rpc(
        'archive_record',
        {
          p_archive_id:
            archivingRecord.archive_id,
        },
      )

    if (error) {
      console.error(
        'Archive failed:',
        error,
      )
      alert(error.message)
      setArchiving(false)
      return
    }

    setRecords(
      (currentRecords) =>
        currentRecords.filter(
          (record) =>
            record.archive_id !==
            archivingRecord.archive_id,
        ),
    )

    setArchivingRecord(null)
    setSelectedRecord(null)
    setArchiving(false)
  }

  /*
   * --------------------------------------------------------------------------
   * Loading / authorization states
   * --------------------------------------------------------------------------
   */

  if (roleLoading || loading) {
    return (
      <main className="archive-page">
        <div className="archive-loading">
          Loading archive...
        </div>
      </main>
    )
  }

  if (!role) {
    return (
      <main className="archive-page">
        <div className="archive-loading">
          You do not have access to the
          PHX Archive.
        </div>
      </main>
    )
  }

  /*
   * --------------------------------------------------------------------------
   * Main UI
   * --------------------------------------------------------------------------
   */

  return (
    <main className="archive-page">
      <div className="archive-shell">

        {/* ---------------------------------------------------------------- */}
        {/* Header */}
        {/* ---------------------------------------------------------------- */}

        <header className="archive-header">
          <div>
            <p className="archive-eyebrow">
              PHX / Internal Archive
            </p>

            <h1>
              PHX Archive
            </h1>

            <p className="archive-description">
              Search and access archived projects,
              locations, crews and storage
              references.
            </p>
          </div>

          <div className="archive-header-meta">
            <span>
              {role}
            </span>

            {isAdmin && (
              <button
                type="button"
                className="archive-add-button"
                onClick={() =>
                  setShowNewRecord(true)
                }
              >
                + Add New Project
              </button>
            )}

            <button
              type="button"
              onClick={async () => {
                await supabase.auth.signOut()
              }}
              className="archive-signout"
            >
              Sign out
            </button>
          </div>
        </header>

        {/* ---------------------------------------------------------------- */}
        {/* Search */}
        {/* ---------------------------------------------------------------- */}

        <section className="archive-search-section">
          <label
            htmlFor="archive-search"
            className="archive-search-label"
          >
            Search archive
          </label>

          <div className="archive-search-controls">
            <input
              id="archive-search"
              type="search"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
                setPage(1)
              }}
              placeholder="Search client, project, category, crew, HDD, city..."
              className="archive-search-input"
            />
            <label className="archive-search-mode">
              <input
                type="checkbox"
                role="switch"
                checked={exactSearch}
                onChange={(event) => {
                  setExactSearch(event.target.checked)
                  setPage(1)
                }}
              />
              Exact matches
            </label>
          </div>
        </section>

        {/* ---------------------------------------------------------------- */}
        {/* Filters */}
        {/* ---------------------------------------------------------------- */}

        <section className="archive-filters">
          <div className="archive-filter-header">
            <h2>Filters</h2>

            <button
              type="button"
              onClick={clearFilters}
              className="archive-clear-filters"
            >
              Clear filters
            </button>
          </div>

          <div className="archive-filter-grid">
            {archiveFilters.map(({ key, label, all }, index) => {
              const value = filters[key] ?? ''
              const options = filterOptions[index]
              const getLabel = (option: string) =>
                key === 'division' && option === SHARED_DIVISION ? SHARED_DIVISION_LABEL : option

              return (
                <label key={key}>
                  {label}

                  <select
                    value={value}
                    onChange={(event) => {
                      const nextValue = event.target.value
                      setFilters((current) => ({ ...current, [key]: nextValue }))
                      setPage(1)
                    }}
                  >
                    <option value="">{all}</option>
                    {value && !options.includes(value) && (
                      <option value={value} disabled>
                        {getLabel(value)} (no matches)
                      </option>
                    )}
                    {options.map((option) => (
                      <option key={option} value={option}>{getLabel(option)}</option>
                    ))}
                  </select>
                </label>
              )
            })}
          </div>
        </section>

        {/* ---------------------------------------------------------------- */}
        {/* Results summary */}
        {/* ---------------------------------------------------------------- */}

        <div className="archive-results-header">
          <div>
            <span className="archive-results-count">
              {filteredRecords.length.toLocaleString()}
            </span>

            <span className="archive-results-label">
              records
            </span>
          </div>

          <div className="archive-results-actions">
            {!error && filteredRecords.length > 0 && (
              <div className="archive-export">
                <select
                  aria-label="Download format"
                  value={exportFormat}
                  onChange={(event) => setExportFormat(event.target.value as ArchiveExportFormat)}
                  disabled={exporting}
                >
                  <option value="csv">CSV</option>
                  <option value="xlsx">XLSX</option>
                  <option value="pdf">PDF</option>
                </select>
                <button type="button" onClick={handleExport} disabled={exporting}>
                  {exporting ? 'Preparing…' : 'Download results'}
                </button>
              </div>
            )}
            <div className="archive-page-count">
              Page {page} of {totalPages}
            </div>
          </div>
        </div>

        {/* ---------------------------------------------------------------- */}
        {/* Table */}
        {/* ---------------------------------------------------------------- */}

        {exportError && <p className="archive-error" role="alert">{exportError}</p>}
        <section className="archive-table-section">
          {error ? (
            <div className="archive-error">
              {error}
            </div>
          ) : paginatedRecords.length === 0 ? (
            <div className="archive-empty">
              No records found.
            </div>
          ) : (
            <div className="archive-table-wrapper">
              <table className="archive-table">
                <thead>
                  <tr>
                    {tableColumns.map(({ label }) => <th key={label}>{label}</th>)}
                  </tr>
                </thead>

                <tbody>
                  {paginatedRecords.map(
                    (record) => (
                      <tr
                        key={record.archive_id}
                        onClick={() =>
                          setSelectedRecord(record)
                        }
                        className="archive-table-row"
                      >
                        {tableColumns.map(({ label, value }) => (
                          <td key={label}>{value(record) || '—'}</td>
                        ))}
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* ---------------------------------------------------------------- */}
        {/* Pagination */}
        {/* ---------------------------------------------------------------- */}

        {filteredRecords.length > 0 && (
          <div className="archive-pagination">
            <button
              type="button"
              disabled={page === 1}
              onClick={() =>
                setPage((current) =>
                  Math.max(
                    1,
                    current - 1,
                  ),
                )
              }
            >
              Previous
            </button>

            <span>
              {page} / {totalPages}
            </span>

            <button
              type="button"
              disabled={
                page === totalPages
              }
              onClick={() =>
                setPage((current) =>
                  Math.min(
                    totalPages,
                    current + 1,
                  ),
                )
              }
            >
              Next
            </button>
          </div>
        )}

        {showNewRecord && isAdmin && (
          <NewArchiveRecord
            onClose={() =>
              setShowNewRecord(false)
            }
            onCreated={async () => {
              setShowNewRecord(false)
              await loadRecords()
            }}
            categoryOptions={categories}
            hddAlphaOptions={hddAlphas}
            hddBetaOptions={hddBetas}
            subCategory1Options={
              subCategory1Options
            }
            subCategory2Options={
              subCategory2Options
            }
            subCategory3Options={
              subCategory3Options
            }
            crewOptions={crewOptions}
            cityOptions={cities}
            stateOptions={states}
          />
        )}

      </div>

      {/* ================================================================== */}
      {/* RECORD DETAIL OVERLAY */}
      {/* ================================================================== */}

      {selectedRecord && (
        <div
          className="archive-detail-overlay"
          onMouseDown={(event) => {
            if (
              event.target ===
              event.currentTarget
            ) {
              setSelectedRecord(null)
            }
          }}
        >
          <aside className="archive-detail-panel">

            {/* ------------------------------------------------------------ */}
            {/* Detail header */}
            {/* ------------------------------------------------------------ */}

            <div className="archive-detail-header">
              <div>
                <p className="archive-detail-eyebrow">
                  Archive Record
                </p>

                <h2>
                  {selectedRecord.project}
                </h2>
              </div>

              <div className="archive-detail-actions">
                {isAdmin && (
                  <>
                    <button
                      type="button"
                      className="archive-edit-button"
                      onClick={() => openRecordEditor(selectedRecord)}
                    >
                      Edit Record
                    </button>

                    <button
                      type="button"
                      className="archive-archive-button"
                      onClick={() =>
                        setArchivingRecord(
                          selectedRecord,
                        )
                      }
                    >
                      Archive Record
                    </button>
                  </>
                )}

                <button
                  type="button"
                  className="archive-detail-close"
                  onClick={() =>
                    setSelectedRecord(null)
                  }
                  aria-label="Close record"
                >
                  ×
                </button>
              </div>
            </div>

            {/* ------------------------------------------------------------ */}
            {/* Detail content */}
            {/* ------------------------------------------------------------ */}

            <div className="archive-detail-content">

              <section className="archive-detail-section">
                <p className="archive-detail-section-label">
                  Project
                </p>

                <div className="archive-detail-grid">

                  <div>
                    <span>Client</span>

                    <strong>
                      {selectedRecord.clients
                        ?.client_name ??
                        '—'}
                    </strong>
                  </div>

                  <div>
                    <span>Project</span>

                    <strong>
                      {selectedRecord.project}
                    </strong>
                  </div>

                  <div>
                    <span>Year</span>

                    <strong>
                      {selectedRecord.year}
                    </strong>
                  </div>

                  <div>
                    <span>Division</span>

                    <strong>
                      {selectedRecord.division}
                    </strong>
                  </div>

                </div>
              </section>

              <section className="archive-detail-section">
                <p className="archive-detail-section-label">
                  Classification
                </p>

                <div className="archive-detail-grid">

                  <div>
                    <span>Category</span>

                    <strong>
                      {selectedRecord.category}
                    </strong>
                  </div>

                  <div>
                    <span>Sub-category 1</span>

                    <strong>
                      {selectedRecord.sub_category_1 ||
                        '—'}
                    </strong>
                  </div>

                  <div>
                    <span>Sub-category 2</span>

                    <strong>
                      {selectedRecord.sub_category_2 ||
                        '—'}
                    </strong>
                  </div>

                  <div>
                    <span>Sub-category 3</span>

                    <strong>
                      {selectedRecord.sub_category_3 ||
                        '—'}
                    </strong>
                  </div>

                </div>
              </section>

              <section className="archive-detail-section">
                <p className="archive-detail-section-label">
                  Storage
                </p>

                <div className="archive-detail-grid">

                  <div>
                    <span>HDD Alpha</span>

                    <strong>
                      {selectedRecord.hdd_alpha}
                    </strong>
                  </div>

                  <div>
                    <span>HDD Beta</span>

                    <strong>
                      {selectedRecord.hdd_beta}
                    </strong>
                  </div>

                </div>
              </section>

              <section className="archive-detail-section">
                <p className="archive-detail-section-label">
                  Crew
                </p>

                <div className="archive-detail-grid">

                  <div>
                    <span>Lead Crew</span>

                    <strong>
                      {selectedRecord.lead_crew ||
                        '—'}
                    </strong>
                  </div>

                  <div>
                    <span>Assistant 1</span>

                    <strong>
                      {selectedRecord.asst_1 ||
                        '—'}
                    </strong>
                  </div>

                  <div>
                    <span>Assistant 2</span>

                    <strong>
                      {selectedRecord.asst_2 ||
                        '—'}
                    </strong>
                  </div>

                  <div>
                    <span>Assistant 3</span>

                    <strong>
                      {selectedRecord.asst_3 ||
                        '—'}
                    </strong>
                  </div>

                </div>
              </section>

              <section className="archive-detail-section">
                <p className="archive-detail-section-label">
                  Location
                </p>

                <div className="archive-detail-grid">

                  <div>
                    <span>City</span>

                    <strong>
                      {selectedRecord.city ||
                        '—'}
                    </strong>
                  </div>

                  <div>
                    <span>State</span>

                    <strong>
                      {selectedRecord.state ||
                        '—'}
                    </strong>
                  </div>

                </div>
              </section>

            </div>

            {/* ------------------------------------------------------------ */}
            {/* Detail footer */}
            {/* ------------------------------------------------------------ */}

            <div className="archive-detail-footer">
              <span>
                Record ID
              </span>

              <code>
                {selectedRecord.archive_id}
              </code>
            </div>

          </aside>

          {/* ================================================================ */}
          {/* EDIT OVERLAY */}
          {/* ================================================================ */}

          {editingRecord && (
            <div
              className="archive-edit-overlay"
              onMouseDown={(event) => {
                if (
                  event.target === event.currentTarget &&
                  !loadingEditClients && !savingEdit
                ) {
                  setEditingRecord(null)
                }
              }}
            >
              <aside className="archive-edit-panel">

                {/* ---------------------------------------------------------- */}
                {/* Edit header */}
                {/* ---------------------------------------------------------- */}

                <div className="archive-detail-header">
                  <div>
                    <p className="archive-detail-eyebrow">
                      Edit Record
                    </p>

                    <h2>
                      {editingRecord.project}
                    </h2>
                  </div>

                  <button
                    type="button"
                    className="archive-detail-close"
                    onClick={() =>
                      setEditingRecord(null)
                    }
                    disabled={loadingEditClients || savingEdit}
                    aria-label="Close edit form"
                  >
                    ×
                  </button>
                </div>

                {/* ---------------------------------------------------------- */}
                {/* Edit form */}
                {/* ---------------------------------------------------------- */}

                <form
                  onSubmit={handleUpdateRecord}
                  className="archive-edit-form"
                >
                  <div className="archive-edit-content">
                    <fieldset className="archive-edit-client" disabled={loadingEditClients || savingEdit}>
                      <legend>Client</legend>
                      <label>
                        Client action
                        <select
                          value={editClientAction}
                          onChange={(event) => {
                            const action = event.target.value
                            if (action === 'existing' || action === 'create' || action === 'rename') {
                              setEditClientAction(action)
                            }
                          }}
                        >
                          <option value="existing">Select existing client</option>
                          <option value="create">Create a new client for this project</option>
                          <option value="rename">Rename current client across all projects</option>
                        </select>
                      </label>
                      {editClientAction === 'existing' ? (
                        <>
                          <label>
                            Search clients
                            <input
                              type="search"
                              value={editClientSearch}
                              onChange={(event) => setEditClientSearch(event.target.value)}
                            />
                          </label>
                          <label>
                            Matching clients
                            <select
                              key={editClientSearch}
                              name="client_id"
                              defaultValue={editClientSearch.trim() ? '' : editingRecord.client_id}
                              required
                            >
                              {editClientSearch.trim() && <option value="">Select a match</option>}
                              {!editClientSearch.trim() && (
                                <option value={editingRecord.client_id}>
                                  {editingRecord.clients?.client_name || 'Current client'}
                                </option>
                              )}
                              {editClients
                                .filter((client) => (editClientSearch.trim() || client.client_id !== editingRecord.client_id)
                                  && client.client_name.toLowerCase().includes(editClientSearch.trim().toLowerCase()))
                                .map((client) => (
                                  <option key={client.client_id} value={client.client_id}>{client.client_name}</option>
                                ))}
                            </select>
                          </label>
                        </>
                      ) : (
                        <label>
                          {editClientAction === 'rename' ? 'Rename ' + (editingRecord.clients?.client_name || 'current client') : 'New client name'}
                          <input
                            key={editClientAction}
                            name="client_name"
                            defaultValue={editClientAction === 'rename'
                              ? editingRecord.clients?.client_name ?? ''
                              : editClientSearch.trim()}
                            pattern=".*\S.*"
                            required
                          />
                        </label>
                      )}
                      {loadingEditClients && <span role="status">Loading clients…</span>}
                      {editClientError && <span role="alert">{editClientError}</span>}
                    </fieldset>

                    <label>
                      HDD Alpha

                      <input
                        name="hdd_alpha"
                        type="text"
                        defaultValue={
                          editingRecord.hdd_alpha
                        }
                        required
                      />
                    </label>

                    <label>
                      HDD Beta

                      <input
                        name="hdd_beta"
                        type="text"
                        defaultValue={
                          editingRecord.hdd_beta
                        }
                        required
                      />
                    </label>

                    <label>
                      Project

                      <input
                        name="project"
                        type="text"
                        defaultValue={
                          editingRecord.project
                        }
                        required
                      />
                    </label>

                    <label>
                      Year

                      <input
                        name="year"
                        type="number"
                        defaultValue={
                          editingRecord.year
                        }
                        required
                      />
                    </label>

                    <label>
                      Division

                      <select
                        name="division"
                        defaultValue={
                          editingRecord.division
                        }
                        required
                      >
                        {divisions.map(
                          (division) => (
                            <option
                              key={division}
                              value={division}
                            >
                              {division}
                            </option>
                          ),
                        )}
                      </select>
                    </label>

                    <label>
                      Category

                      <select
                        name="category"
                        defaultValue={
                          editingRecord.category
                        }
                        required
                      >
                        {categories.map(
                          (category) => (
                            <option
                              key={category}
                              value={category}
                            >
                              {category}
                            </option>
                          ),
                        )}
                      </select>
                    </label>

                    <label>
                      Sub-category 1

                      <select
                        name="sub_category_1"
                        defaultValue={
                          editingRecord.sub_category_1 ??
                          ''
                        }
                      >
                        <option value="">
                          None
                        </option>

                        {subCategory1Options.map(
                          (subCategory) => (
                            <option
                              key={subCategory}
                              value={subCategory}
                            >
                              {subCategory}
                            </option>
                          ),
                        )}
                      </select>
                    </label>

                    <label>
                      Sub-category 2

                      <select
                        name="sub_category_2"
                        defaultValue={
                          editingRecord.sub_category_2 ??
                          ''
                        }
                      >
                        <option value="">
                          None
                        </option>

                        {subCategory2Options.map(
                          (subCategory) => (
                            <option
                              key={subCategory}
                              value={subCategory}
                            >
                              {subCategory}
                            </option>
                          ),
                        )}
                      </select>
                    </label>

                    <label>
                      Sub-category 3

                      <select
                        name="sub_category_3"
                        defaultValue={
                          editingRecord.sub_category_3 ??
                          ''
                        }
                      >
                        <option value="">
                          None
                        </option>

                        {subCategory3Options.map(
                          (subCategory) => (
                            <option
                              key={subCategory}
                              value={subCategory}
                            >
                              {subCategory}
                            </option>
                          ),
                        )}
                      </select>
                    </label>

                    <label>
                      Lead Crew

                      <input
                        name="lead_crew"
                        type="text"
                        defaultValue={
                          editingRecord.lead_crew ??
                          ''
                        }
                      />
                    </label>

                    <label>
                      Assistant 1

                      <input
                        name="asst_1"
                        type="text"
                        defaultValue={
                          editingRecord.asst_1 ??
                          ''
                        }
                      />
                    </label>

                    <label>
                      Assistant 2

                      <input
                        name="asst_2"
                        type="text"
                        defaultValue={
                          editingRecord.asst_2 ??
                          ''
                        }
                      />
                    </label>

                    <label>
                      Assistant 3

                      <input
                        name="asst_3"
                        type="text"
                        defaultValue={
                          editingRecord.asst_3 ??
                          ''
                        }
                      />
                    </label>

                    <label>
                      City

                      <input
                        name="city"
                        type="text"
                        defaultValue={
                          editingRecord.city ??
                          ''
                        }
                      />
                    </label>

                    <label>
                      State

                      <input
                        name="state"
                        type="text"
                        defaultValue={
                          editingRecord.state ??
                          ''
                        }
                      />
                    </label>

                  </div>

                  {/* -------------------------------------------------------- */}
                  {/* Edit footer */}
                  {/* -------------------------------------------------------- */}

                  <div className="archive-edit-footer">
                    <button
                      type="button"
                      className="archive-edit-cancel"
                      disabled={loadingEditClients || savingEdit}
                      onClick={() =>
                        setEditingRecord(null)
                      }
                    >
                      Cancel
                    </button>

                    <button
                      type="submit"
                      className="archive-edit-save"
                      disabled={loadingEditClients || savingEdit}
                    >
                      {savingEdit ? 'Saving…' : 'Save changes'}
                    </button>
                  </div>

                </form>

              </aside>
            </div>
          )}

          {/* ================================================================ */}
          {/* ARCHIVE CONFIRMATION OVERLAY */}
          {/* ================================================================ */}

          {archivingRecord && (
            <div
              className="archive-confirm-overlay"
              onMouseDown={(event) => {
                if (
                  event.target ===
                    event.currentTarget &&
                  !archiving
                ) {
                  setArchivingRecord(null)
                }
              }}
            >
              <div className="archive-confirm-panel">

                <p className="archive-detail-eyebrow">
                  Archive Record
                </p>

                <h2>
                  Are you sure?
                </h2>

                <p className="archive-confirm-description">
                  This will remove this record from
                  the active archive. An
                  administrator can restore it
                  later.
                </p>

                <div className="archive-confirm-record">
                  <strong>
                    {archivingRecord.project}
                  </strong>

                  <span>
                    {archivingRecord.division}
                    {' · '}
                    {archivingRecord.year}
                    {' · '}
                    {archivingRecord.category}
                  </span>
                </div>

                <div className="archive-confirm-actions">

                  <button
                    type="button"
                    className="archive-confirm-cancel"
                    disabled={archiving}
                    onClick={() =>
                      setArchivingRecord(null)
                    }
                  >
                    Cancel
                  </button>

                  <button
                    type="button"
                    className="archive-confirm-submit"
                    disabled={archiving}
                    onClick={
                      handleArchiveRecord
                    }
                  >
                    {archiving
                      ? 'Archiving...'
                      : 'Archive record'}
                  </button>

                </div>

              </div>
            </div>
          )}

        </div>
      )}

    </main>
  )
}

export default Archive