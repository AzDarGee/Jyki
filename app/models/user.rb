# frozen_string_literal: true

class User < ApplicationRecord
  STUDIO_PLAN_TIERS = {
    "studio_master_192_64" => "Studio Master (192kHz / 64-bit)",
    "producer_pro_96_32" => "Producer Pro (96kHz / 32-bit float)",
    "indie_creator_48_24" => "Indie Creator (48kHz / 24-bit)"
  }.freeze

  STUDIO_PLANS = {
    "studio_master" => "Studio Master",
    "producer_pro" => "Producer Pro",
    "indie_creator" => "Indie Creator"
  }.freeze

  PROJECT_ROLES = {
    "owner" => "Owner (Full Admin)",
    "editor" => "Editor (Write Tracks & CRDT)",
    "collaborator" => "Collaborator (Stem & Mix)",
    "viewer" => "Viewer (Read-Only)"
  }.freeze

  ROLES = [ "OWNER", "EDITOR", "PRODUCER", "COLLABORATOR", "VIEWER" ].freeze

  DEFAULT_UI_PREFERENCES = {
    "theme" => "midnight",
    "mixer_open" => true,
    "auto_lanes" => true,
    "sound_browser_open" => true,
    "track_headers_open" => true,
    "right_sidebar_open" => true,
    "right_sidebar_tool" => "chat",
    "mode" => "create",
    "submode" => "song",
    "library_tab" => "library",
    "renderer" => "webgpu",
    "zoom" => 100.0,
    "follow_playhead" => true,
    "master_meter_mode" => "wave",
    "master_audio_sync" => true,
    "playback_sync_mode" => "sync",
    "master_dsp_sync" => true,
    "master_audio_sources" => {
      "workstation" => true,
      "dj" => true,
      "studio" => true
    },
    "updated_at_ms" => 0
  }.freeze

  VALID_THEMES = [ "midnight", "saffron", "frost" ].freeze
  VALID_RIGHT_SIDEBAR_TOOLS = [ "chat", "branches", "remote", "notes" ].freeze
  VALID_MODES = [ "create", "dj", "studio" ].freeze
  VALID_SUBMODES = [ "song", "ideas" ].freeze
  VALID_LIBRARY_TABS = [ "library", "my_samples", "plugins" ].freeze
  VALID_RENDERERS = [ "webgpu", "webgl2", "canvas2d" ].freeze
  VALID_METER_MODES = [ "wave", "fft" ].freeze
  VALID_PLAYBACK_SYNC_MODES = [ "sync", "individual" ].freeze

  attr_accessor :login

  has_many :projects, dependent: :destroy, inverse_of: :user
  has_many :sound_library_items, dependent: :destroy, inverse_of: :user

  def accessible_projects
    Project.accessible_by(self)
  end

  devise :database_authenticatable, :registerable,
         :recoverable, :rememberable, :validatable,
         :confirmable, :lockable, :timeoutable, :trackable,
         :omniauthable, omniauth_providers: [ :google_oauth2 ], stretches: 10

  normalizes :email, with: ->(e) { e.to_s.strip.downcase }
  normalizes :username, with: ->(u) { u.to_s.strip.sub(/\A@/, "").downcase }

  validates :username, presence: true, uniqueness: { case_sensitive: false }, length: { minimum: 2, maximum: 40 }
  validates :studio_plan_tier, inclusion: { in: STUDIO_PLAN_TIERS.keys }
  validates :studio_plan, inclusion: { in: STUDIO_PLANS.keys }
  validates :project_role, inclusion: { in: PROJECT_ROLES.keys }
  validates :role, inclusion: { in: ROLES }

  before_validation :assign_studio_defaults

  def self.find_for_database_authentication(warden_conditions)
    conditions = warden_conditions.dup
    login_value = conditions.delete(:login).to_s.strip.sub(/\A@/, "").downcase
    if login_value.present?
      where(conditions.to_h).find_by("LOWER(username) = :val OR LOWER(email) = :val", val: login_value)
    elsif conditions.key?(:username) || conditions.key?(:email)
      where(conditions.to_h).first
    end
  end

  def initials
    handle = username.presence || email.to_s.split("@").first.presence || "GU"
    parts = handle.split(/[_\-. ]+/).reject(&:blank?)
    if parts.length >= 2
      "#{parts[0][0]}#{parts[1][0]}".upcase
    else
      handle.slice(0, 2).upcase
    end
  end

  def studio_plan_label
    STUDIO_PLAN_TIERS[studio_plan_tier] || STUDIO_PLAN_TIERS["studio_master_192_64"]
  end

  def studio_plan_short_label
    STUDIO_PLANS[studio_plan] || "Studio Master"
  end

  def project_role_label
    PROJECT_ROLES[project_role] || "Owner (Full Admin)"
  end

  def effective_permissions(project: nil)
    effective_role =
      if project.present?
        entry = project.collaborator_entry_for(self)
        entry ? entry.role.downcase : nil
      else
        project_role
      end

    in_project_acl = project.nil? || effective_role.present?
    can_write_dsp = in_project_acl && [ "owner", "editor", "collaborator" ].include?(effective_role)
    can_manage_samples = in_project_acl && [ "owner", "editor" ].include?(effective_role)
    can_commit_crdt = in_project_acl && [ "owner", "editor" ].include?(effective_role)
    can_cloud_sync = in_project_acl && [ "studio_master", "producer_pro" ].include?(studio_plan)
    can_lossless_export = in_project_acl && [ "studio_master", "producer_pro" ].include?(studio_plan)
    can_manage_acl = in_project_acl && (effective_role == "owner" || (project.present? && project.can_manage_acl?(self)))
    can_chat = in_project_acl

    [
      {
        label: "Track DSP, Mixer & Automation Write",
        granted: can_write_dsp,
        status: !in_project_acl ? "DENIED" : (can_write_dsp ? "GRANTED" : "READ-ONLY")
      },
      {
        label: "Project Sample Library Upload & Delete",
        granted: can_manage_samples,
        status: !in_project_acl ? "DENIED" : (can_manage_samples ? "GRANTED" : "RESTRICTED")
      },
      {
        label: "Yjs CRDT Branch Commit & Checkout",
        granted: can_commit_crdt,
        status: !in_project_acl ? "DENIED" : (can_commit_crdt ? "GRANTED" : "READ-ONLY")
      },
      {
        label: "Firestore Cloud Project Sync",
        granted: can_cloud_sync,
        status: !in_project_acl ? "DENIED" : (can_cloud_sync ? "GRANTED" : "LOCAL ONLY")
      },
      {
        label: "96kHz / 192kHz Lossless Stem Export",
        granted: can_lossless_export,
        status: !in_project_acl ? "DENIED" : (can_lossless_export ? "GRANTED" : "48KHZ ONLY")
      },
      {
        label: "Project Collaborator ACL Management",
        granted: can_manage_acl,
        status: !in_project_acl ? "DENIED" : (can_manage_acl ? "GRANTED" : "RESTRICTED")
      },
      {
        label: "Studio Project Room & DM Chat",
        granted: can_chat,
        status: can_chat ? "GRANTED" : "DENIED"
      }
    ]
  end

  def self.from_omniauth(auth)
    email = auth&.info&.email.to_s.strip.downcase
    user = find_by(provider: auth.provider, uid: auth.uid)
    user ||= find_by(email: email) if email.present?
    user ||= new

    user.provider = auth.provider
    user.uid = auth.uid
    user.email = email if user.email.blank? && email.present?
    user.avatar_url = auth&.info&.image if auth&.info&.image.present?

    if user.new_record?
      base_handle = email.split("@").first.to_s.gsub(/[^a-z0-9_]/, "_").squeeze("_").gsub(/\A_|_\z/, "")
      base_handle = "producer_#{SecureRandom.hex(3)}" if base_handle.length < 2
      base_handle = base_handle.slice(0, 32)

      candidate = base_handle
      while where("LOWER(username) = ?", candidate).exists?
        candidate = "#{base_handle}_#{SecureRandom.hex(2)}"
      end

      user.username = candidate
      user.display_name = auth&.info&.name.presence || candidate.titleize
      user.password = Devise.friendly_token[0, 20]
      user.studio_plan_tier = "studio_master_192_64"
      user.studio_plan = "studio_master"
      user.project_role = "owner"
      user.role = "OWNER"
    elsif auth&.info&.name.present? && (user.display_name.blank? || user.display_name == "Saanskara")
      user.display_name = auth.info.name
    end

    user.skip_confirmation! if user.respond_to?(:skip_confirmation!) && user.confirmed_at.blank?
    user.save if user.new_record? || user.changed?
    user
  end

  def self.sanitize_ui_preferences(raw_attrs)
    return {} unless raw_attrs.respond_to?(:to_h) || raw_attrs.respond_to?(:to_unsafe_h)

    src = (raw_attrs.respond_to?(:to_unsafe_h) ? raw_attrs.to_unsafe_h : raw_attrs.to_h).stringify_keys
    bool_caster = ActiveModel::Type::Boolean.new
    out = {}

    %w[
      mixer_open auto_lanes sound_browser_open track_headers_open
      right_sidebar_open follow_playhead master_audio_sync master_dsp_sync
    ].each do |key|
      out[key] = bool_caster.cast(src[key]) if src.key?(key)
    end

    if src.key?("theme") && VALID_THEMES.include?(src["theme"].to_s)
      out["theme"] = src["theme"].to_s
    end
    if src.key?("right_sidebar_tool") && VALID_RIGHT_SIDEBAR_TOOLS.include?(src["right_sidebar_tool"].to_s)
      out["right_sidebar_tool"] = src["right_sidebar_tool"].to_s
    end
    if src.key?("mode") && VALID_MODES.include?(src["mode"].to_s)
      out["mode"] = src["mode"].to_s
    end
    if src.key?("submode") && VALID_SUBMODES.include?(src["submode"].to_s)
      out["submode"] = src["submode"].to_s
    end
    if src.key?("library_tab") && VALID_LIBRARY_TABS.include?(src["library_tab"].to_s)
      out["library_tab"] = src["library_tab"].to_s
    end
    if src.key?("renderer") && VALID_RENDERERS.include?(src["renderer"].to_s)
      out["renderer"] = src["renderer"].to_s
    end
    if src.key?("master_meter_mode") && VALID_METER_MODES.include?(src["master_meter_mode"].to_s)
      out["master_meter_mode"] = src["master_meter_mode"].to_s
    end
    if src.key?("playback_sync_mode") && VALID_PLAYBACK_SYNC_MODES.include?(src["playback_sync_mode"].to_s)
      out["playback_sync_mode"] = src["playback_sync_mode"].to_s
    end
    if src.key?("zoom")
      zoom_num = src["zoom"].to_f
      out["zoom"] = zoom_num.clamp(0.01, 1_000_000.0).round(2) if zoom_num.positive?
    end
    if src["master_audio_sources"].is_a?(Hash)
      raw_sources = src["master_audio_sources"].stringify_keys
      sources = {}
      %w[workstation dj studio].each do |src_key|
        sources[src_key] = bool_caster.cast(raw_sources[src_key]) if raw_sources.key?(src_key)
      end
      out["master_audio_sources"] = sources if sources.any?
    end
    if src.key?("updated_at_ms")
      ts = src["updated_at_ms"].to_i
      out["updated_at_ms"] = ts if ts.positive?
    end

    out
  end

  def workstation_ui_preferences(project_key = nil)
    root = (ui_preferences_jsonb || {}).deep_stringify_keys
    global_prefs = root["global"].is_a?(Hash) ? root["global"] : {}
    project_prefs =
      if project_key.present? && root["projects"].is_a?(Hash) && root["projects"][project_key.to_s].is_a?(Hash)
        root["projects"][project_key.to_s]
      else
        {}
      end

    merged = DEFAULT_UI_PREFERENCES.deep_dup
    merged.merge!(global_prefs.except("master_audio_sources"))
    merged.merge!(project_prefs.except("master_audio_sources"))
    merged["master_audio_sources"] = DEFAULT_UI_PREFERENCES["master_audio_sources"]
      .merge(global_prefs["master_audio_sources"].is_a?(Hash) ? global_prefs["master_audio_sources"] : {})
      .merge(project_prefs["master_audio_sources"].is_a?(Hash) ? project_prefs["master_audio_sources"] : {})
    merged
  end

  def merge_workstation_ui_preferences!(raw_attrs, project_key = nil)
    sanitized = self.class.sanitize_ui_preferences(raw_attrs)
    return workstation_ui_preferences(project_key) if sanitized.empty?

    sanitized["updated_at_ms"] ||= (Time.current.to_f * 1000).to_i

    root = (ui_preferences_jsonb || {}).deep_stringify_keys
    root["global"] = {} unless root["global"].is_a?(Hash)
    root["projects"] = {} unless root["projects"].is_a?(Hash)

    # Master audio sync, main DSP sync & theme preferences apply globally across Workstation, DJ Deck, and Studio
    global_patch = sanitized.slice("theme", "master_audio_sync", "master_dsp_sync", "master_audio_sources", "master_meter_mode", "updated_at_ms")
    if global_patch.key?("master_audio_sources")
      existing_global_sources = root["global"]["master_audio_sources"].is_a?(Hash) ? root["global"]["master_audio_sources"] : {}
      global_patch["master_audio_sources"] = existing_global_sources.merge(global_patch["master_audio_sources"])
    end
    root["global"].merge!(global_patch)

    if project_key.present?
      pkey = project_key.to_s
      existing_proj = root["projects"][pkey].is_a?(Hash) ? root["projects"][pkey] : {}
      if sanitized.key?("master_audio_sources")
        existing_proj_sources = existing_proj["master_audio_sources"].is_a?(Hash) ? existing_proj["master_audio_sources"] : {}
        sanitized = sanitized.merge("master_audio_sources" => existing_proj_sources.merge(sanitized["master_audio_sources"]))
      end
      root["projects"][pkey] = existing_proj.merge(sanitized)
    else
      root["global"].merge!(sanitized)
    end

    update!(ui_preferences_jsonb: root)
    workstation_ui_preferences(project_key)
  end

  private

    def assign_studio_defaults
      self.studio_plan_tier = "studio_master_192_64" if studio_plan_tier.blank?
      self.studio_plan = "studio_master" if studio_plan.blank?
      self.project_role = "owner" if project_role.blank?
      self.role = project_role.to_s.upcase if role.blank? && ROLES.include?(project_role.to_s.upcase)
      self.role = "OWNER" if role.blank?
      self.display_name = "Saanskara" if display_name.blank?
      self.provider = "GOOGLE.COM" if provider.blank?
      self.storage_node_id = "4PS1G6fg..." if storage_node_id.blank?
    end
end
