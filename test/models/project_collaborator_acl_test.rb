# frozen_string_literal: true

require "test_helper"

class ProjectCollaboratorAclTest < ActiveSupport::TestCase
  self.fixture_table_names = []

  setup do
    @owner = create_user("acl_owner")
    @editor = create_user("acl_editor")
    @collab = create_user("acl_collab")
    @viewer = create_user("acl_viewer")
    @outsider = create_user("acl_outsider")

    @project = Project.create!(
      name: "ACL Test Session",
      user: @owner
    )
  end

  test "automatically enrolls project owner in project collaborator ACL as OWNER" do
    entry = @project.collaborator_entry_for(@owner)
    assert_not_nil entry
    assert_equal @project.acl_slug, entry.project_slug
    assert_equal "OWNER", entry.role
    assert @project.collaborator?(@owner)
    assert @project.can_edit?(@owner)
    assert @project.can_manage_acl?(@owner)
  end

  test "enforces collaborator roles and denies non-ACL users" do
    assert_not @project.collaborator?(@outsider)
    assert_not @project.can_edit?(@outsider)
    assert_not @project.can_manage_acl?(@outsider)

    @project.grant_collaborator!(user: @editor, role: "EDITOR")
    @project.grant_collaborator!(user: @collab, role: "COLLABORATOR")
    @project.grant_collaborator!(user: @viewer, role: "VIEWER")

    assert @project.collaborator?(@editor)
    assert @project.can_edit?(@editor)
    assert_not @project.can_manage_acl?(@editor)

    assert @project.collaborator?(@collab)
    assert @project.can_edit?(@collab)
    assert_not @project.can_manage_acl?(@collab)

    assert @project.collaborator?(@viewer)
    assert_not @project.can_edit?(@viewer)
    assert_not @project.can_manage_acl?(@viewer)

    # Matching also works by email if username differs
    email_matched_user = create_user("different_handle", email: "invited_by_email@example.com")
    @project.grant_collaborator!(username: "invited_alias", email: "invited_by_email@example.com", role: "EDITOR")
    assert @project.collaborator?(email_matched_user)
    assert @project.can_edit?(email_matched_user)

    # Revoking immediately removes access
    @project.project_collaborators.find_by!(username: @editor.username).destroy!
    assert_not @project.collaborator?(@editor)
    assert_not @project.can_edit?(@editor)
  end

  private

    def create_user(handle, email: "#{handle}@example.com")
      User.create!(
        username: handle,
        email: email,
        password: "password123",
        password_confirmation: "password123",
        confirmed_at: Time.current
      )
    end
end
