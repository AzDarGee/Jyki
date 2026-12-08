# frozen_string_literal: true

class Project < ApplicationRecord
  belongs_to :user, optional: true, inverse_of: :projects
  belongs_to :crdt_branch, optional: true, inverse_of: :projects

  has_many :automation_lanes, dependent: :destroy, inverse_of: :project
  has_many :track_clips, dependent: :destroy, inverse_of: :project
  has_many :midi_clips, dependent: :destroy, inverse_of: :project
  has_many :tracks, -> { order(:position, :id) }, dependent: :destroy, inverse_of: :project
  has_many :audio_samples, dependent: :nullify, inverse_of: :project
  has_many :project_collaborators, foreign_key: :project_slug, primary_key: :slug, dependent: :destroy

  enum :workspace_mode, {
    daw: "daw",
    dj_6deck: "dj_6deck",
    hybrid: "hybrid"
  }, default: :daw, validate: true

  validates :name, presence: true
  validates :bpm, numericality: { greater_than: 0 }
  validates :ppqn, numericality: { only_integer: true, greater_than: 0 }
  validates :sample_rate, numericality: { only_integer: true, greater_than: 0 }
  validates :time_signature_numerator, numericality: { only_integer: true, greater_than: 0 }
  validates :time_signature_denominator, numericality: { only_integer: true, greater_than: 0 }
  validates :root_note, numericality: { only_integer: true, in: 0..127 }, allow_nil: true
  validates :theme_name, presence: true

  before_validation :ensure_project_identifiers
  after_create :ensure_owner_in_collaborator_acl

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

    def ensure_project_identifiers
      self.uuid ||= SecureRandom.uuid
      if slug.blank? && name.present?
        base = name.to_s.parameterize.presence || "project"
        self.slug = "#{base}-#{uuid.split('-').first}"
      end
    end
end
