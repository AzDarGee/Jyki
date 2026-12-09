# frozen_string_literal: true

class AddProjectTypeAndDescriptionToProjects < ActiveRecord::Migration[8.1]
  def change
    add_column :projects, :project_type, :string, default: "beat", null: false
    add_column :projects, :description, :text
    add_index :projects, :project_type
    add_index :projects, [ :user_id, :updated_at ]
  end
end
