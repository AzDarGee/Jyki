# frozen_string_literal: true

class AddSnapshotsAndProjectToCrdtBranches < ActiveRecord::Migration[8.1]
  def change
    add_reference :crdt_branches, :project, null: true, foreign_key: { on_delete: :cascade }
    add_column :crdt_branches, :parent_branch_id, :bigint
    add_column :crdt_branches, :snapshot_jsonb, :jsonb, default: {}, null: false
    add_column :crdt_branches, :commit_message, :string
    add_column :crdt_branches, :author_name, :string, default: "producer", null: false
    add_column :crdt_branches, :version_number, :integer, default: 1, null: false
    add_column :crdt_branches, :hlc_watermark, :string

    add_foreign_key :crdt_branches, :crdt_branches, column: :parent_branch_id, on_delete: :nullify
    add_index :crdt_branches, :parent_branch_id
    add_index :crdt_branches, [ :project_id, :created_at ]
    add_index :crdt_branches, [ :project_id, :name ]
  end
end
