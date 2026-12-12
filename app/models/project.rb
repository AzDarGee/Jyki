# frozen_string_literal: true

class Project < ApplicationRecord
  DEFAULT_MASTER_DSP_CONFIG = {
    "enabled" => true,
    "muted" => false,
    "hpf_hz" => 20.0,
    "lpf_hz" => 20_000.0,
    "low_shelf_db" => 0.0,
    "mid_peak_db" => 0.0,
    "mid_peak_hz" => 1_200.0,
    "mid_peak_q" => 1.0,
    "high_shelf_db" => 0.0,
    "drive" => 0.0,
    "stereo_width" => 1.0,
    "comp_threshold_db" => -12.0,
    "comp_ratio" => 3.0,
    "comp_attack_ms" => 5.0,
    "comp_release_ms" => 120.0,
    "makeup_gain_db" => 0.0,
    "limiter_ceiling_db" => -0.3,
    "preset" => "clean_master"
  }.freeze

  PROJECT_TYPES = {
    "beat" => {
      label: "Beat",
      short_label: "BEAT",
      icon: "🥁",
      color: "#f59e0b",
      default_bpm: 140.0,
      time_signature_numerator: 4,
      time_signature_denominator: 4,
      total_bars: 32,
      loop_end_bar: 9.0,
      summary: "808 sub, drums, melodies & percussion",
      default_timeline: {
        "loop_enabled" => true,
        "metronome_enabled" => true,
        "grid_step_bars" => 0.25
      },
      default_ui_state: {
        "mode" => "create",
        "submode" => "song",
        "mixer_open" => true,
        "auto_lanes" => true,
        "sound_browser_open" => true,
        "track_headers_open" => true,
        "right_sidebar_open" => true,
        "right_sidebar_tool" => "chat",
        "library_tab" => "library",
        "zoom" => 100.0,
        "follow_playhead" => true
      },
      default_note: "Beat session notes: 808 sub bass pocket, drum bus punch, and hook melody arrangement.",
      markers: [
        { "id" => "m_intro", "bar" => 1.0, "label" => "Intro", "color" => "#f59e0b" },
        { "id" => "m_hook", "bar" => 5.0, "label" => "Hook", "color" => "#14b8a6" },
        { "id" => "m_verse", "bar" => 13.0, "label" => "Verse", "color" => "#38bdf8" }
      ],
      starter_tracks: [
        { name: "01. 808 Sub Bass", track_type: "audio", color_hex: "#14b8a6", volume_db: -1.5, armed: true, nr: true, wave_style: "sub808" },
        { name: "02. Melody Synth", track_type: "midi", color_hex: "#f59e0b", volume_db: -3.0, armed: false, nr: false, wave_style: "midiArp" },
        { name: "03. Hi-Hats & Perc", track_type: "audio", color_hex: "#2dd4bf", volume_db: -4.0, armed: false, nr: true, wave_style: "granular" },
        { name: "04. Drum Bus", track_type: "bus", color_hex: "#ea580c", volume_db: -0.5, armed: false, nr: false, wave_style: "drumBus" }
      ]
    },
    "album" => {
      label: "Album / LP",
      short_label: "ALBUM",
      icon: "💿",
      color: "#a855f7",
      default_bpm: 120.0,
      time_signature_numerator: 4,
      time_signature_denominator: 4,
      total_bars: 64,
      loop_end_bar: 17.0,
      summary: "Multi-track album master & arrangement",
      default_timeline: {
        "loop_enabled" => false,
        "metronome_enabled" => false,
        "grid_step_bars" => 0.25
      },
      default_ui_state: {
        "mode" => "create",
        "submode" => "song",
        "mixer_open" => true,
        "auto_lanes" => true,
        "sound_browser_open" => true,
        "track_headers_open" => true,
        "right_sidebar_open" => true,
        "right_sidebar_tool" => "branches",
        "library_tab" => "library",
        "zoom" => 80.0,
        "follow_playhead" => true
      },
      default_note: "Album / LP master notes: track sequencing, stem balance, and master bus loudness targets (-14 LUFS streaming / -9 LUFS club).",
      markers: [
        { "id" => "m_t1", "bar" => 1.0, "label" => "Track 01", "color" => "#a855f7" },
        { "id" => "m_t2", "bar" => 17.0, "label" => "Track 02", "color" => "#f59e0b" },
        { "id" => "m_t3", "bar" => 33.0, "label" => "Track 03", "color" => "#14b8a6" }
      ],
      starter_tracks: [
        { name: "01. Lead Vocals", track_type: "audio", color_hex: "#14b8a6", volume_db: -1.0, armed: true, nr: true, wave_style: "granular" },
        { name: "02. Keys & Harmony", track_type: "midi", color_hex: "#f59e0b", volume_db: -3.0, armed: false, nr: false, wave_style: "midiArp" },
        { name: "03. Bass Guitar", track_type: "audio", color_hex: "#2dd4bf", volume_db: -2.0, armed: false, nr: true, wave_style: "sub808" },
        { name: "04. Rhythm & Drums", track_type: "bus", color_hex: "#ea580c", volume_db: -0.8, armed: false, nr: false, wave_style: "drumBus" },
        { name: "05. Album Master Bus", track_type: "bus", color_hex: "#a855f7", volume_db: 0.0, armed: false, nr: false, wave_style: "drumBus" }
      ]
    },
    "ringtone" => {
      label: "Ringtone",
      short_label: "RINGTONE",
      icon: "🔔",
      color: "#38bdf8",
      default_bpm: 128.0,
      time_signature_numerator: 4,
      time_signature_denominator: 4,
      total_bars: 16,
      loop_end_bar: 9.0,
      summary: "Punchy 15–30s mobile alert & loop",
      default_timeline: {
        "loop_enabled" => true,
        "metronome_enabled" => false,
        "grid_step_bars" => 0.125
      },
      default_ui_state: {
        "mode" => "create",
        "submode" => "song",
        "mixer_open" => false,
        "auto_lanes" => false,
        "sound_browser_open" => true,
        "track_headers_open" => true,
        "right_sidebar_open" => false,
        "right_sidebar_tool" => "chat",
        "library_tab" => "library",
        "zoom" => 150.0,
        "follow_playhead" => true
      },
      default_note: "Ringtone target: 15–30s punchy mobile hook with clean loop boundary and bright midrange clarity for phone speakers.",
      markers: [
        { "id" => "m_start", "bar" => 1.0, "label" => "Hook In", "color" => "#38bdf8" },
        { "id" => "m_loop", "bar" => 9.0, "label" => "30s Max", "color" => "#f59e0b" }
      ],
      starter_tracks: [
        { name: "01. Signature Chime", track_type: "midi", color_hex: "#f59e0b", volume_db: -1.0, armed: false, nr: false, wave_style: "midiArp" },
        { name: "02. Hook Pluck", track_type: "audio", color_hex: "#14b8a6", volume_db: -2.0, armed: true, nr: true, wave_style: "granular" },
        { name: "03. Sub Pulse", track_type: "audio", color_hex: "#2dd4bf", volume_db: -3.5, armed: false, nr: true, wave_style: "sub808" }
      ]
    },
    "ad" => {
      label: "Ad / Commercial",
      short_label: "AD SPOT",
      icon: "📣",
      color: "#14b8a6",
      default_bpm: 118.0,
      time_signature_numerator: 4,
      time_signature_denominator: 4,
      total_bars: 16,
      loop_end_bar: 16.0,
      summary: "30s/15s voiceover, music bed & SFX",
      default_timeline: {
        "loop_enabled" => false,
        "metronome_enabled" => false,
        "grid_step_bars" => 0.25
      },
      default_ui_state: {
        "mode" => "create",
        "submode" => "song",
        "mixer_open" => true,
        "auto_lanes" => true,
        "sound_browser_open" => false,
        "track_headers_open" => true,
        "right_sidebar_open" => true,
        "right_sidebar_tool" => "notes",
        "library_tab" => "my_samples",
        "zoom" => 140.0,
        "follow_playhead" => true
      },
      default_note: "Commercial spot brief: 0s hook, 20s CTA, 30s tag. Keep VO ducking music bed by -6 dB and broadcast bus at -16 LUFS.",
      markers: [
        { "id" => "m_hook", "bar" => 1.0, "label" => "Hook 0s", "color" => "#14b8a6" },
        { "id" => "m_cta", "bar" => 11.0, "label" => "CTA 20s", "color" => "#f59e0b" },
        { "id" => "m_tag", "bar" => 15.0, "label" => "Tag 30s", "color" => "#ec4899" }
      ],
      starter_tracks: [
        { name: "01. Voiceover (VO)", track_type: "audio", color_hex: "#14b8a6", volume_db: 0.0, armed: true, nr: true, wave_style: "granular" },
        { name: "02. Music Bed", track_type: "audio", color_hex: "#2dd4bf", volume_db: -9.5, armed: false, nr: false, wave_style: "sub808" },
        { name: "03. SFX & Risers", track_type: "audio", color_hex: "#f59e0b", volume_db: -4.0, armed: false, nr: false, wave_style: "drumBus" },
        { name: "04. Broadcast Bus", track_type: "bus", color_hex: "#ea580c", volume_db: -1.0, armed: false, nr: false, wave_style: "drumBus" }
      ]
    },
    "comedy" => {
      label: "Comedy / Sketch",
      short_label: "COMEDY",
      icon: "🎭",
      color: "#ec4899",
      default_bpm: 100.0,
      time_signature_numerator: 4,
      time_signature_denominator: 4,
      total_bars: 48,
      loop_end_bar: 17.0,
      summary: "Stand-up, sketch dialogue, stings & SFX",
      default_timeline: {
        "loop_enabled" => false,
        "metronome_enabled" => false,
        "grid_step_bars" => 0.5
      },
      default_ui_state: {
        "mode" => "create",
        "submode" => "song",
        "mixer_open" => false,
        "auto_lanes" => false,
        "sound_browser_open" => false,
        "track_headers_open" => true,
        "right_sidebar_open" => true,
        "right_sidebar_tool" => "notes",
        "library_tab" => "my_samples",
        "zoom" => 90.0,
        "follow_playhead" => true
      },
      default_note: "Comedy / sketch rundown: Cold Open -> Bit 01 -> Punchline. Cue rimshots & SFX stings cleanly around dialogue.",
      markers: [
        { "id" => "m_open", "bar" => 1.0, "label" => "Cold Open", "color" => "#ec4899" },
        { "id" => "m_bit1", "bar" => 9.0, "label" => "Bit 01", "color" => "#f59e0b" },
        { "id" => "m_punch", "bar" => 25.0, "label" => "Punchline", "color" => "#14b8a6" }
      ],
      starter_tracks: [
        { name: "01. Comic / Host Mic", track_type: "audio", color_hex: "#14b8a6", volume_db: 0.0, armed: true, nr: true, wave_style: "granular" },
        { name: "02. Guest / Cast Mic", track_type: "audio", color_hex: "#2dd4bf", volume_db: 0.0, armed: false, nr: true, wave_style: "granular" },
        { name: "03. SFX & Rimshots", track_type: "audio", color_hex: "#f59e0b", volume_db: -3.5, armed: false, nr: false, wave_style: "drumBus" },
        { name: "04. Intro/Outro Sting", track_type: "midi", color_hex: "#ea580c", volume_db: -5.0, armed: false, nr: false, wave_style: "midiArp" }
      ]
    },
    "song" => {
      label: "Single / Song",
      short_label: "SONG",
      icon: "🎵",
      color: "#f59e0b",
      default_bpm: 124.0,
      time_signature_numerator: 4,
      time_signature_denominator: 4,
      total_bars: 48,
      loop_end_bar: 9.0,
      summary: "Full vocal & instrumental song structure",
      default_timeline: {
        "loop_enabled" => true,
        "metronome_enabled" => true,
        "grid_step_bars" => 0.25
      },
      default_ui_state: {
        "mode" => "create",
        "submode" => "song",
        "mixer_open" => true,
        "auto_lanes" => true,
        "sound_browser_open" => true,
        "track_headers_open" => true,
        "right_sidebar_open" => true,
        "right_sidebar_tool" => "chat",
        "library_tab" => "library",
        "zoom" => 100.0,
        "follow_playhead" => true
      },
      default_note: "Single / Song session: track lead vocal takes, lock chord progression, and automate chorus lifts.",
      markers: [
        { "id" => "m_intro", "bar" => 1.0, "label" => "Intro", "color" => "#f59e0b" },
        { "id" => "m_verse", "bar" => 9.0, "label" => "Verse", "color" => "#38bdf8" },
        { "id" => "m_chorus", "bar" => 17.0, "label" => "Chorus", "color" => "#14b8a6" }
      ],
      starter_tracks: [
        { name: "01. Lead Vocal", track_type: "audio", color_hex: "#14b8a6", volume_db: -1.0, armed: true, nr: true, wave_style: "granular" },
        { name: "02. Chords / Synth", track_type: "midi", color_hex: "#f59e0b", volume_db: -3.0, armed: false, nr: false, wave_style: "midiArp" },
        { name: "03. Bass", track_type: "audio", color_hex: "#2dd4bf", volume_db: -2.0, armed: false, nr: true, wave_style: "sub808" },
        { name: "04. Drums Bus", track_type: "bus", color_hex: "#ea580c", volume_db: -0.8, armed: false, nr: false, wave_style: "drumBus" }
      ]
    },
    "soundtrack" => {
      label: "Film / Game Score",
      short_label: "SCORE",
      icon: "🎬",
      color: "#ea580c",
      default_bpm: 96.0,
      time_signature_numerator: 4,
      time_signature_denominator: 4,
      total_bars: 64,
      loop_end_bar: 17.0,
      summary: "Cinematic cues, strings, brass & atmos",
      default_timeline: {
        "loop_enabled" => false,
        "metronome_enabled" => false,
        "grid_step_bars" => 0.25
      },
      default_ui_state: {
        "mode" => "create",
        "submode" => "song",
        "mixer_open" => true,
        "auto_lanes" => true,
        "sound_browser_open" => true,
        "track_headers_open" => true,
        "right_sidebar_open" => true,
        "right_sidebar_tool" => "notes",
        "library_tab" => "library",
        "zoom" => 75.0,
        "follow_playhead" => true
      },
      default_note: "Score cue sheet: map Cue In to Climax dynamics with expression automation on strings and atmos beds.",
      markers: [
        { "id" => "m_cue", "bar" => 1.0, "label" => "Cue In", "color" => "#ea580c" },
        { "id" => "m_climax", "bar" => 25.0, "label" => "Climax", "color" => "#f59e0b" }
      ],
      starter_tracks: [
        { name: "01. Strings Ensemble", track_type: "midi", color_hex: "#f59e0b", volume_db: -2.5, armed: false, nr: false, wave_style: "midiArp" },
        { name: "02. Atmos Texture", track_type: "audio", color_hex: "#14b8a6", volume_db: -4.0, armed: true, nr: true, wave_style: "granular" },
        { name: "03. Sub & Impacts", track_type: "audio", color_hex: "#2dd4bf", volume_db: -2.0, armed: false, nr: false, wave_style: "sub808" },
        { name: "04. Orchestra Bus", track_type: "bus", color_hex: "#ea580c", volume_db: -0.5, armed: false, nr: false, wave_style: "drumBus" }
      ]
    },
    "podcast" => {
      label: "Podcast / Talk",
      short_label: "PODCAST",
      icon: "🎙️",
      color: "#2dd4bf",
      default_bpm: 100.0,
      time_signature_numerator: 4,
      time_signature_denominator: 4,
      total_bars: 64,
      loop_end_bar: 17.0,
      summary: "Multi-mic speech, bumpers & sponsor spots",
      default_timeline: {
        "loop_enabled" => false,
        "metronome_enabled" => false,
        "grid_step_bars" => 0.5
      },
      default_ui_state: {
        "mode" => "create",
        "submode" => "song",
        "mixer_open" => false,
        "auto_lanes" => false,
        "sound_browser_open" => false,
        "track_headers_open" => true,
        "right_sidebar_open" => true,
        "right_sidebar_tool" => "notes",
        "library_tab" => "my_samples",
        "zoom" => 80.0,
        "follow_playhead" => true
      },
      default_note: "Podcast episode outline: Intro -> Topic 01 -> Outro. Keep Host & Guest mics leveled around -16 LUFS.",
      markers: [
        { "id" => "m_intro", "bar" => 1.0, "label" => "Intro", "color" => "#2dd4bf" },
        { "id" => "m_topic", "bar" => 9.0, "label" => "Topic 01", "color" => "#f59e0b" }
      ],
      starter_tracks: [
        { name: "01. Host Mic", track_type: "audio", color_hex: "#14b8a6", volume_db: 0.0, armed: true, nr: true, wave_style: "granular" },
        { name: "02. Guest Mic", track_type: "audio", color_hex: "#2dd4bf", volume_db: 0.0, armed: false, nr: true, wave_style: "granular" },
        { name: "03. Bumper Music", track_type: "audio", color_hex: "#f59e0b", volume_db: -8.0, armed: false, nr: false, wave_style: "sub808" }
      ]
    },
    "custom" => {
      label: "Custom Blank",
      short_label: "CUSTOM",
      icon: "✨",
      color: "#8e8a83",
      default_bpm: 120.0,
      time_signature_numerator: 4,
      time_signature_denominator: 4,
      total_bars: 32,
      loop_end_bar: 9.0,
      summary: "Clean studio canvas tailored to your flow",
      default_timeline: {
        "loop_enabled" => true,
        "metronome_enabled" => false,
        "grid_step_bars" => 0.25
      },
      default_ui_state: {
        "mode" => "create",
        "submode" => "song",
        "mixer_open" => true,
        "auto_lanes" => false,
        "sound_browser_open" => true,
        "track_headers_open" => true,
        "right_sidebar_open" => false,
        "right_sidebar_tool" => "chat",
        "library_tab" => "library",
        "zoom" => 100.0,
        "follow_playhead" => true
      },
      default_note: "Custom blank studio canvas — configure tracks, routing, and tempo to fit your workflow.",
      markers: [
        { "id" => "m_start", "bar" => 1.0, "label" => "Start", "color" => "#f59e0b" }
      ],
      starter_tracks: [
        { name: "01. Audio 01", track_type: "audio", color_hex: "#14b8a6", volume_db: 0.0, armed: true, nr: true, wave_style: "sub808" },
        { name: "02. MIDI 01", track_type: "midi", color_hex: "#f59e0b", volume_db: 0.0, armed: false, nr: false, wave_style: "midiArp" }
      ]
    }
  }.freeze

  belongs_to :user, optional: true, inverse_of: :projects
  belongs_to :crdt_branch, optional: true, inverse_of: :projects

  has_many :crdt_branches, dependent: :delete_all, inverse_of: :project
  has_many :automation_lanes, dependent: :destroy, inverse_of: :project
  has_many :track_clips, dependent: :destroy, inverse_of: :project
  has_many :midi_clips, dependent: :destroy, inverse_of: :project
  has_many :tracks, -> { order(:position, :id) }, dependent: :destroy, inverse_of: :project
  has_many :audio_samples, dependent: :nullify, inverse_of: :project
  has_many :sound_library_items, dependent: :nullify, inverse_of: :project
  has_many :project_collaborators, foreign_key: :project_slug, primary_key: :slug, dependent: :destroy

  enum :workspace_mode, {
    daw: "daw",
    dj_6deck: "dj_6deck",
    hybrid: "hybrid"
  }, default: :daw, validate: true

  validates :name, presence: true, length: { maximum: 120 }
  validates :project_type, presence: true, inclusion: { in: PROJECT_TYPES.keys }
  validates :bpm, numericality: { greater_than: 0 }
  validates :ppqn, numericality: { only_integer: true, greater_than: 0 }
  validates :sample_rate, numericality: { only_integer: true, greater_than: 0 }
  validates :time_signature_numerator, numericality: { only_integer: true, greater_than: 0 }
  validates :time_signature_denominator, numericality: { only_integer: true, greater_than: 0 }
  validates :root_note, numericality: { only_integer: true, in: 0..127 }, allow_nil: true
  validates :theme_name, presence: true

  before_validation :ensure_project_identifiers
  after_create :ensure_owner_in_collaborator_acl
  before_destroy :detach_crdt_branches, prepend: true

  def self.accessible_by(candidate_user)
    return none unless candidate_user.present?

    handle = candidate_user.username.to_s.strip.sub(/\A@/, "").downcase
    email = candidate_user.email.to_s.strip.downcase
    collab_slugs =
      if handle.present? && email.present?
        ProjectCollaborator.where("LOWER(username) = :h OR (email <> '' AND LOWER(email) = :e)", h: handle, e: email).pluck(:project_slug)
      elsif handle.present?
        ProjectCollaborator.where("LOWER(username) = :h", h: handle).pluck(:project_slug)
      else
        []
      end

    if collab_slugs.any?
      where("projects.user_id = :uid OR projects.slug IN (:slugs)", uid: candidate_user.id, slugs: collab_slugs)
        .order(updated_at: :desc, id: :desc)
    else
      where(user_id: candidate_user.id).order(updated_at: :desc, id: :desc)
    end
  end

  def project_type_meta
    PROJECT_TYPES[project_type.to_s] || PROJECT_TYPES["beat"]
  end

  def default_workstation_ui_state
    (project_type_meta[:default_ui_state] || {}).deep_dup
  end

  def master_dsp_config
    stored = settings_jsonb&.dig("master_dsp")
    DEFAULT_MASTER_DSP_CONFIG.merge(stored.is_a?(Hash) ? stored.stringify_keys : {})
  end

  def master_out_state
    {
      "master_volume_db" => (master_volume_db || 0.0).to_f.clamp(-24.0, 6.0).round(2),
      "master_dsp" => master_dsp_config
    }
  end

  def seed_template_content!(seed_tracks: true, author: nil)
    meta = project_type_meta
    timeline_defaults = {
      "loop_enabled" => true,
      "loop_start_bar" => 1.0,
      "loop_end_bar" => meta[:loop_end_bar].to_f,
      "snap_enabled" => true,
      "grid_step_bars" => 0.25,
      "follow_playhead" => true,
      "metronome_enabled" => false,
      "total_bars" => meta[:total_bars].to_i,
      "time_signature_numerator" => time_signature_numerator,
      "time_signature_denominator" => time_signature_denominator,
      "markers" => meta[:markers].map(&:dup)
    }.merge(meta[:default_timeline] || {})

    merged_settings = (settings_jsonb || {}).deep_dup
    merged_settings["timeline"] = timeline_defaults.merge(merged_settings["timeline"].is_a?(Hash) ? merged_settings["timeline"] : {})
    unless merged_settings["studio_note"].is_a?(Hash) && merged_settings["studio_note"]["content"].present?
      merged_settings["studio_note"] = {
        "tuning_hz" => "440 Hz",
        "content" => description.presence || meta[:default_note].to_s
      }
    end
    merged_settings["seeded_defaults"] = true
    update!(settings_jsonb: merged_settings)

    if tracks.empty?
      template_tracks = seed_tracks ? meta[:starter_tracks] : [ meta[:starter_tracks].first ]
      template_tracks.each_with_index do |attrs, idx|
        formatted_num = format("%02d", idx + 1)
        tracks.create!(
          name: attrs[:name],
          track_type: attrs[:track_type],
          position: idx,
          color_hex: attrs[:color_hex],
          volume_db: attrs[:volume_db],
          pan: 0.0,
          muted: false,
          soloed: false,
          armed: attrs[:armed],
          input_routing_jsonb: {
            "number" => formatted_num,
            "short_name" => attrs[:name],
            "mixer_name" => attrs[:name],
            "nr" => attrs[:nr],
            "fx_active" => 1,
            "fx_total" => 4,
            "wave_style" => attrs[:wave_style],
            "clips" => []
          }
        )
      end
    end

    if crdt_branches.empty?
      CrdtSyncEngine.commit_branch!(
        self,
        name: "main",
        commit_message: "Initial #{meta[:label]} template",
        author: author.presence || user&.username.presence || "producer"
      )
    end

    self
  end

  def acl_slug
    slug.presence || "proj_default"
  end

  def ensure_owner_in_collaborator_acl
    return unless user.present?

    grant_collaborator!(user: user, role: "OWNER")
  rescue ActiveRecord::RecordInvalid, ActiveRecord::RecordNotUnique
    ProjectCollaborator.find_for_user(self, user)
  end

  def grant_collaborator!(user: nil, username: nil, email: nil, role: "EDITOR")
    clean_handle = (username.presence || user&.username).to_s.strip.sub(/\A@/, "").downcase
    return nil if clean_handle.blank?

    matched_user = user || User.find_by("LOWER(username) = ?", clean_handle)
    resolved_email = email.presence || matched_user&.email.presence || "#{clean_handle}@saanskara.studio"
    normalized_role = role.to_s.upcase.presence || "EDITOR"
    normalized_role = "EDITOR" unless ProjectCollaborator::ALL_ROLES.key?(normalized_role)

    collab = ProjectCollaborator.find_or_initialize_by(project_slug: acl_slug, username: clean_handle)
    collab.email = resolved_email
    collab.role = normalized_role
    collab.external_user_id = "usr_#{clean_handle}"
    collab.added_at_label = "Added #{Time.current.utc.strftime('%H:%M')} UTC" if collab.new_record? || collab.added_at_label.blank?
    collab.save!
    collab
  end

  def collaborator_entry_for(candidate_user)
    return nil unless candidate_user.present?

    entry = ProjectCollaborator.find_for_user(self, candidate_user)
    return entry if entry.present?

    if user_id.present? && user_id == candidate_user.id
      ensure_owner_in_collaborator_acl
    end
  end

  def collaborator?(candidate_user)
    collaborator_entry_for(candidate_user).present?
  end

  def collaborator_role_for(candidate_user)
    collaborator_entry_for(candidate_user)&.role
  end

  def can_edit?(candidate_user)
    entry = collaborator_entry_for(candidate_user)
    entry.present? && entry.can_edit?
  end

  def can_manage_acl?(candidate_user)
    return false unless candidate_user.present?
    return true if user_id.present? && user_id == candidate_user.id

    entry = collaborator_entry_for(candidate_user)
    entry.present? && entry.can_manage_acl?
  end

  def collaborator_roster
    ProjectCollaborator.for_project(self).to_a
  end

  def ticks_to_seconds(ticks)
    return 0.0 if bpm.to_f <= 0.0 || ppqn.to_i <= 0

    (ticks.to_f * 60.0) / (bpm.to_f * ppqn.to_f)
  end

  def seconds_to_ticks(seconds)
    return 0 if bpm.to_f <= 0.0 || ppqn.to_i <= 0

    ((seconds.to_f * bpm.to_f * ppqn.to_f) / 60.0).round
  end

  def ticks_to_frames(ticks)
    (ticks_to_seconds(ticks) * sample_rate.to_f).round
  end

  def frames_to_ticks(frames)
    return 0 if sample_rate.to_i <= 0

    seconds_to_ticks(frames.to_f / sample_rate.to_f)
  end

  private

    def detach_crdt_branches
      update_columns(crdt_branch_id: nil) if crdt_branch_id.present?
      crdt_branches.update_all(parent_branch_id: nil)
      crdt_branches.delete_all
    end

    def ensure_project_identifiers
      self.uuid ||= SecureRandom.uuid
      if slug.blank? && name.present?
        base = name.to_s.parameterize.presence || "project"
        self.slug = "#{base}-#{uuid.split('-').first}"
      end
    end
end
