# frozen_string_literal: true

class ProjectCollaborator < ApplicationRecord
  ALL_ROLES = {
    "OWNER" => "Owner (Full Admin)",
    "EDITOR" => "Editor (Write Tracks & CRDT)",
    "COLLABORATOR" => "Collaborator (Stem & Mix)",
    "VIEWER" => "Viewer (Read-Only)"
  }.freeze

  ACL_ROLES = {
    "EDITOR" => "Editor (Write Tracks & CRDT)",
    "COLLABORATOR" => "Collaborator (Stem & Mix)",
    "VIEWER" => "Viewer (Read-Only)"
  }.freeze

  EDIT_ROLES = [ "OWNER", "EDITOR", "COLLABORATOR" ].freeze
  ADMIN_ROLES = [ "OWNER" ].freeze

  normalizes :username, with: ->(u) { u.to_s.strip.sub(/\A@/, "").downcase }
  normalizes :email, with: ->(e) { e.to_s.strip.downcase }

  validates :project_slug, presence: true
  validates :username, presence: true, uniqueness: { scope: :project_slug, case_sensitive: false }
  validates :role, inclusion: { in: ALL_ROLES.keys }

  before_validation :ensure_collaborator_metadata

  def owner?
    role == "OWNER"
  end

  def can_edit?
    EDIT_ROLES.include?(role)
  end

  def can_manage_acl?
    ADMIN_ROLES.include?(role)
  end

  def matches_user?(user)
    return false unless user.present?

    return true if user.username.present? && username.casecmp?(user.username.to_s)
    return true if email.present? && user.email.present? && email.casecmp?(user.email.to_s)

    false
  end

  def self.for_project(project_or_slug)
    slug = project_or_slug.is_a?(Project) ? project_or_slug.acl_slug : project_or_slug.to_s.presence || "proj_default"
    where(project_slug: slug).order(:id)
  end

  def self.find_for_user(project_or_slug, user)
    return nil unless user.present?

    scope = for_project(project_or_slug)
    handle = user.username.to_s.strip.sub(/\A@/, "").downcase
    email = user.email.to_s.strip.downcase

    if handle.present? && email.present?
      scope.find_by("LOWER(username) = :handle OR (email <> '' AND LOWER(email) = :email)", handle: handle, email: email)
    elsif handle.present?
      scope.find_by("LOWER(username) = :handle", handle: handle)
    elsif email.present?
      scope.find_by("email <> '' AND LOWER(email) = :email", email: email)
    end
  end

  def self.default_roster_for(project_slug = "proj_default")
    existing = where(project_slug: project_slug).order(:id).to_a
    return existing if existing.any?

    [
      create!(
        project_slug: project_slug,
        username: "aria_mastering",
        external_user_id: "usr_aria_mastering",
        email: "aria@saanskara.studio",
        role: "EDITOR",
        added_at_label: "Added 17:00 UTC"
      ),
      create!(
        project_slug: project_slug,
        username: "devon_synth",
        external_user_id: "usr_devon_synth",
        email: "devon@saanskara.studio",
        role: "COLLABORATOR",
        added_at_label: "Added 17:05 UTC"
      )
    ]
  rescue ActiveRecord::RecordInvalid, ActiveRecord::RecordNotUnique
    where(project_slug: project_slug).order(:id).to_a
  end

  private

    def ensure_collaborator_metadata
      self.project_slug = "proj_default" if project_slug.blank?
      self.role = role.to_s.upcase.presence || "EDITOR"
      self.role = "EDITOR" unless ALL_ROLES.key?(self.role)
      self.external_user_id = "usr_#{username}" if external_user_id.blank? && username.present?
      self.email = "#{username}@saanskara.studio" if email.blank? && username.present?
      self.added_at_label = "Added #{Time.current.utc.strftime('%H:%M')} UTC" if added_at_label.blank?
    end
end
